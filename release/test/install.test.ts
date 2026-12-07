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
import { promisify } from "node:util";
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

async function install(
  env: Record<string, string>,
  options: { onPath?: boolean; base?: string | null } = {},
): Promise<Result> {
  const dir = mkdtempSync(join(root, "bin-"));
  rmSync(dir, { recursive: true });
  const path = [
    fakes,
    ...(options.onPath === true ? [dir] : []),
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
      "",
      "koopla-hub latest · Linux amd64",
      "",
      expect.stringMatching(
        /^ok {4}Downloaded koopla-hub_linux_amd64\.tar\.gz {2}0\.0 MB$/u,
      ),
      `ok    Checksum matches  sha256 ${sum.slice(0, 4)}…${sum.slice(60)}`,
      "      Signature not checked: KOOPLA_DOWNLOAD_URL isn't a published release",
      `ok    Installed koopla-hub 9.9.9  ~/${basename(result.dir)}/koopla-hub`,
      "",
      "next  Next  koopla-hub",
      "next        then open http://localhost:7400",
      "",
      "",
    ]);
    expect(existsSync(join(result.dir, "koopla-hub"))).toBe(true);
  });

  it("picks arm64 on a Mac, even under Rosetta", async () => {
    const result = await install({
      FAKE_OS: "Darwin",
      FAKE_ARCH: "x86_64",
      FAKE_ROSETTA: "1",
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("koopla-hub latest · macOS arm64");
    expect(result.stdout).toContain(
      "Downloaded koopla-hub_darwin_arm64.tar.gz",
    );
  });

  it("downloads a pinned version from its release", async () => {
    const calls = join(root, "curl-calls");
    const fakeCurl = mkdtempSync(join(root, "curl-"));
    executable(
      join(fakeCurl, "curl"),
      `#!/bin/sh\necho "$@" >>"${calls}"\nexit 22\n`,
    );
    const result = await install(
      {
        KOOPLA_VERSION: "v1.2.3",
        PATH: `${fakes}:${fakeCurl}:${process.env["PATH"] ?? ""}`,
      },
      { base: null },
    );
    expect(result.code).toBe(1);
    expect(readFileSync(calls, "utf8")).toContain(
      "https://github.com/koopla-dev/koopla/releases/download/v1.2.3/koopla-hub_linux_amd64.tar.gz",
    );
    expect(result.stdout).toContain("koopla-hub 1.2.3 · Linux amd64");
    expect(result.stderr).toContain(
      "fail  Couldn't download koopla-hub_linux_amd64.tar.gz",
    );
  });

  it("installs nothing when the checksum doesn't match", async () => {
    const result = await install({ FAKE_ARCH: "aarch64" });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(
      /^\nfail {2}Checksum doesn't match for koopla-hub_linux_arm64\.tar\.gz\n {6}Expected 77b0…9d14, got [0-9a-f]{4}…[0-9a-f]{4}\. Nothing was installed\.\n\n$/u,
    );
    expect(existsSync(result.dir)).toBe(false);
  });

  it.each([
    ["FreeBSD", "amd64", "koopla-hub has no build for FreeBSD amd64"],
    ["Linux", "riscv64", "koopla-hub has no build for Linux riscv64"],
    ["MINGW64_NT-10.0", "x86_64", "install.sh doesn't install on Windows"],
  ])("stops on %s %s, and links the releases", async (os, arch, message) => {
    const result = await install({ FAKE_OS: os, FAKE_ARCH: arch });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`fail  ${message}`);
    expect(result.stderr).toContain(
      "https://github.com/koopla-dev/koopla/releases",
    );
  });

  it("prints the line that puts the folder on the PATH", async () => {
    const result = await install({});
    expect(result.stdout).toContain(
      `~/${basename(result.dir)} is not on your PATH. Add it:\n  export PATH="${result.dir}:$PATH"\n`,
    );
  });

  it("writes no colour under NO_COLOR or when stdout isn't a terminal", async () => {
    for (const env of [{ NO_COLOR: "1" }, {}]) {
      const result = await install(env);
      expect(result.stdout + result.stderr).not.toContain("\u001b[");
    }
  });
});
