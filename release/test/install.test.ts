/**
 * release/install.sh against fixture archives on a file:// base, with a fake
 * uname so one machine plays every platform (ADR-0029 §12).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const script = resolve(import.meta.dirname, "../install.sh");

let root: string;
let releases: string;
let fakes: string;

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** An archive holding a koopla-hub that prints its version. */
async function archive(name: string, version: string): Promise<string> {
  const folder = mkdtempSync(join(root, "archive-"));
  executable(
    join(folder, "koopla-hub"),
    `#!/bin/sh\necho "koopla-hub ${version}"\n`,
  );
  await run("tar", ["-czf", join(releases, name), "-C", folder, "koopla-hub"]);
  return createHash("sha256")
    .update(readFileSync(join(releases, name)))
    .digest("hex");
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "koopla-install-"));
  releases = join(root, "releases");
  fakes = join(root, "fakes");
  mkdirSync(releases);
  mkdirSync(fakes);
  const sums = [
    `${await archive("koopla-hub_linux_amd64.tar.gz", "9.9.9")}  koopla-hub_linux_amd64.tar.gz`,
    `${await archive("koopla-hub_darwin_arm64.tar.gz", "9.9.9")}  koopla-hub_darwin_arm64.tar.gz`,
    // Not the archive's real checksum.
    `${"77b0".padEnd(60, "0")}9d14  koopla-hub_linux_arm64.tar.gz`,
  ];
  await archive("koopla-hub_linux_arm64.tar.gz", "9.9.9");
  writeFileSync(join(releases, "checksums.txt"), `${sums.join("\n")}\n`);

  executable(
    join(fakes, "uname"),
    '#!/bin/sh\ncase $1 in -s) echo "$FAKE_OS" ;; -m) echo "$FAKE_ARCH" ;; esac\n',
  );
  executable(join(fakes, "sysctl"), '#!/bin/sh\necho "${FAKE_ROSETTA:-0}"\n');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  dir: string;
}

interface Options {
  /** Put the install folder on the PATH. */
  onPath?: boolean;
  /** `KOOPLA_DOWNLOAD_URL`: the fixtures by default, unset with null. */
  base?: string | null;
  /** A koopla-hub already in the install folder, printing this version. */
  existing?: string;
  /** Another koopla-hub on the PATH before the install folder. */
  shadowed?: boolean;
}

async function install(
  env: Record<string, string>,
  options: Options = {},
): Promise<Result> {
  const dir = mkdtempSync(join(root, "bin-"));
  if (options.existing === undefined) {
    rmSync(dir, { recursive: true });
  } else {
    executable(
      join(dir, "koopla-hub"),
      `#!/bin/sh\necho "koopla-hub ${options.existing}"\n`,
    );
  }
  const shadow = mkdtempSync(join(root, "shadow-"));
  if (options.shadowed === true) {
    executable(join(shadow, "koopla-hub"), "#!/bin/sh\n");
  }
  const path = [
    fakes,
    ...(options.shadowed === true ? [shadow] : []),
    ...(options.onPath === true || options.shadowed === true ? [dir] : []),
    process.env["PATH"] ?? "",
  ].join(":");
  const base =
    options.base === undefined
      ? { KOOPLA_DOWNLOAD_URL: `file://${releases}` }
      : options.base === null
        ? {}
        : { KOOPLA_DOWNLOAD_URL: options.base };
  try {
    const { stdout, stderr } = await run("sh", [script], {
      env: {
        PATH: path,
        HOME: root,
        LANG: "C.UTF-8",
        KOOPLA_INSTALL_DIR: dir,
        FAKE_OS: "Linux",
        FAKE_ARCH: "x86_64",
        ...base,
        ...env,
      },
    });
    return { code: 0, stdout, stderr, dir };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return {
      code: failed.code,
      stdout: failed.stdout,
      stderr: failed.stderr,
      dir,
    };
  }
}

/** A fake curl that logs its arguments and fails as on a 404. */
function failingCurl(): { calls: string; path: string } {
  const calls = join(mkdtempSync(join(root, "calls-")), "curl-calls");
  const folder = mkdtempSync(join(root, "curl-"));
  executable(
    join(folder, "curl"),
    `#!/bin/sh\necho "$@" >>"${calls}"\nexit 22\n`,
  );
  return {
    calls,
    path: `${fakes}:${folder}:${process.env["PATH"] ?? ""}`,
  };
}

// The copy is design/specs/install-sh.md's. The tests read plain mode, as a
// pipe gets it; FORCE_COLOR shows the pretty layout.
describe("install.sh", () => {
  it("installs koopla-hub, checks its checksum and says what's next", async () => {
    const result = await install({}, { onPath: true });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const sum = readFileSync(join(releases, "checksums.txt"), "utf8").slice(
      0,
      64,
    );
    expect(result.stdout.split("\n")).toEqual([
      "  koopla-hub, from KOOPLA_DOWNLOAD_URL, Linux amd64",
      "",
      "ok    Downloaded koopla-hub_linux_amd64.tar.gz  <0.1 MB",
      `ok    Checksum matches  sha256 ${sum.slice(0, 4)}…${sum.slice(60)}`,
      "  Signature not checked: KOOPLA_DOWNLOAD_URL isn't a published release",
      `ok    Installed koopla-hub 9.9.9  ~/${basename(result.dir)}/koopla-hub`,
      "",
      "next  1  Start the hub          koopla-hub",
      "next  2  Open the dashboard     http://localhost:7400",
      "",
    ]);
    expect(existsSync(join(result.dir, "koopla-hub"))).toBe(true);
  });

  it("draws the pretty layout under FORCE_COLOR", async () => {
    const result = await install({ FORCE_COLOR: "1" }, { onPath: true });
    expect(result.code).toBe(0);
    const text = stripVTControlCharacters(result.stdout);
    expect(result.stdout).toContain("\u001b[");
    expect(text.split("\n")).toEqual([
      "",
      "  koopla-hub · from KOOPLA_DOWNLOAD_URL · Linux amd64",
      "",
      "✓ Downloaded koopla-hub_linux_amd64.tar.gz  <0.1 MB",
      expect.stringMatching(
        /^✓ Checksum matches {2}sha256 [0-9a-f]{4}…[0-9a-f]{4}$/u,
      ),
      "  Signature not checked: KOOPLA_DOWNLOAD_URL isn't a published release",
      `✓ Installed koopla-hub 9.9.9  ~/${basename(result.dir)}/koopla-hub`,
      "",
      "┃ Next",
      "┃ 1  Start the hub          koopla-hub",
      "┃ 2  Open the dashboard     http://localhost:7400",
      "",
      "",
    ]);
  });

  it("picks arm64 on a Mac, even under Rosetta", async () => {
    const result = await install({
      FAKE_OS: "Darwin",
      FAKE_ARCH: "x86_64",
      FAKE_ROSETTA: "1",
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "koopla-hub, from KOOPLA_DOWNLOAD_URL, macOS arm64",
    );
    expect(result.stdout).toContain(
      "Downloaded koopla-hub_darwin_arm64.tar.gz",
    );
  });

  it("downloads a pinned version from its release", async () => {
    const curl = failingCurl();
    const result = await install(
      { KOOPLA_VERSION: "v1.2.3", PATH: curl.path },
      { base: null },
    );
    expect(result.code).toBe(1);
    expect(readFileSync(curl.calls, "utf8")).toContain(
      "https://github.com/koopla-dev/koopla/releases/download/v1.2.3/koopla-hub_linux_amd64.tar.gz",
    );
    expect(result.stdout).toBe("  koopla-hub 1.2.3, Linux amd64\n\n");
    expect(result.stderr).toBe(
      [
        "error Couldn't download koopla-hub_linux_amd64.tar.gz",
        "      why: Tried https://github.com/koopla-dev/koopla/releases/download/v1.2.3/koopla-hub_linux_amd64.tar.gz. Nothing was installed.",
        "      try: check that 1.2.3 is a release: https://github.com/koopla-dev/koopla/releases",
        "",
      ].join("\n"),
    );
  });

  it("downloads the latest release when no version is pinned", async () => {
    const curl = failingCurl();
    const result = await install({ PATH: curl.path }, { base: null });
    expect(result.code).toBe(1);
    expect(readFileSync(curl.calls, "utf8")).toContain(
      "https://github.com/koopla-dev/koopla/releases/latest/download/koopla-hub_linux_amd64.tar.gz",
    );
    expect(result.stdout).toBe("  koopla-hub, latest release, Linux amd64\n\n");
    expect(result.stderr).toContain(
      "      try: check your connection, then run this again\n",
    );
  });

  it("installs nothing when the checksum doesn't match", async () => {
    const result = await install({ FAKE_ARCH: "aarch64" });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(
      /^error Checksum doesn't match for koopla-hub_linux_arm64\.tar\.gz\n {6}why: Expected 77b0…9d14, got [0-9a-f]{4}…[0-9a-f]{4}\. Nothing was installed\.\n {6}try: run it again, in case the download was damaged\n {6}try: if it fails again, report it: https:\/\/github\.com\/koopla-dev\/koopla\/issues\n$/u,
    );
    expect(existsSync(result.dir)).toBe(false);
  });

  it.each([
    [
      "FreeBSD",
      "amd64",
      "koopla-hub has no build for FreeBSD amd64",
      "see every build: https://github.com/koopla-dev/koopla/releases\n",
    ],
    [
      "Linux",
      "riscv64",
      "koopla-hub has no build for Linux riscv64",
      "see every build: https://github.com/koopla-dev/koopla/releases\n",
    ],
    [
      "MINGW64_NT-10.0",
      "x86_64",
      "install.sh doesn't install on Windows",
      "download it: https://github.com/koopla-dev/koopla/releases/latest\n",
    ],
  ])(
    "stops on %s %s, and links the releases",
    async (os, arch, message, link) => {
      const result = await install({ FAKE_OS: os, FAKE_ARCH: arch });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(`error ${message}\n`);
      expect(result.stderr).toContain(`      try: ${link}`);
    },
  );

  it("says which version it replaced", async () => {
    const result = await install({}, { onPath: true, existing: "9.0.0" });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `ok    Installed koopla-hub 9.9.9  ~/${basename(result.dir)}/koopla-hub, replaced 9.0.0\n  A running koopla-hub keeps 9.0.0 until you restart it.\n`,
    );
  });

  it("says when the version was already there", async () => {
    const result = await install({}, { onPath: true, existing: "9.9.9" });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `ok    Installed koopla-hub 9.9.9  ~/${basename(result.dir)}/koopla-hub, same version as before\n\n`,
    );
  });

  it("prints the line that puts the folder on the PATH, and runs it by its path", async () => {
    const result = await install({});
    const shown = `~/${basename(result.dir)}`;
    expect(result.stdout).toContain(
      `\nwarn  ${shown} isn't on your PATH\n      Add it in your shell's profile: export PATH="$HOME/${basename(result.dir)}:$PATH"\n\nnext  1  Start the hub          ${shown}/koopla-hub\n`,
    );
  });

  it("warns when another koopla-hub comes first on the PATH", async () => {
    const result = await install({}, { shadowed: true });
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(
      /\nwarn {2}\/.*\/shadow-[^/]+\/koopla-hub comes first on your PATH\n {6}Typing koopla-hub runs that one\. Remove it, or run this one by its path\.\n/u,
    );
    expect(result.stdout).toContain(
      `next  1  Start the hub          ~/${basename(result.dir)}/koopla-hub\n`,
    );
  });

  it("writes ... for … without a UTF-8 locale", async () => {
    const result = await install({ LANG: "C" }, { onPath: true });
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/sha256 [0-9a-f]{4}\.\.\.[0-9a-f]{4}\n/u);
    expect(result.stdout).not.toContain("…");
  });

  it("writes no colour under NO_COLOR or when stdout isn't a terminal", async () => {
    for (const env of [
      { NO_COLOR: "1" },
      { NO_COLOR: "1", FORCE_COLOR: "1" },
      {},
    ]) {
      const result = await install(env);
      expect(result.stdout + result.stderr).not.toContain("\u001b[");
    }
  });
});
