// Finding the hub binary (ADR-0032 §4): each source in order, a --bin or
// KOOPLA_HUB_BIN that isn't a file, a binary that doesn't answer as a hub,
// and when the versions differ. The binaries are files on disk; --version
// is scripted through exec.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findBinary,
  HubBinaryInvalidError,
  HubBinaryMissingError,
  lastLines,
  versionsDiffer,
  type BinaryHost,
} from "../../src/daemon/index.js";
import { BadArgumentError } from "../../src/kit/index.js";
import type { Exec, ExecResult } from "../../src/router/index.js";

const posix = process.platform !== "win32";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "koopla-binary-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A file at root/path, executable unless told otherwise. */
function file(path: string, executable = true): string {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, "#!/bin/sh\n");
  chmodSync(full, executable ? 0o755 : 0o644);
  return full;
}

interface Run {
  readonly command: string;
  readonly args: readonly string[];
}

/** A host whose exec answers every --version with answer. */
function host(
  env: Record<string, string>,
  answer: ExecResult | "hang" = { exitCode: 0, output: "koopla-hub 0.2.0\n" },
): BinaryHost & { readonly runs: Run[] } {
  const runs: Run[] = [];
  const exec: Exec = (command, args, { signal }) => {
    runs.push({ command, args });
    if (answer !== "hang") return Promise.resolve(answer);
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => {
        resolve({ exitCode: 143, output: "" });
      });
    });
  };
  return {
    platform: posix ? "linux" : "win32",
    env,
    homedir: join(root, "home"),
    cwd: join(root, "project"),
    exec,
    signal: new AbortController().signal,
    runs,
  };
}

describe.runIf(posix)("findBinary on macOS and Linux", () => {
  it("takes --bin first, resolved from the working folder", async () => {
    const bin = file("project/build/koopla-hub");
    file("path/koopla-hub");
    const h = host({
      KOOPLA_HUB_BIN: file("env/koopla-hub"),
      PATH: join(root, "path"),
    });
    await expect(findBinary(h, "build/koopla-hub")).resolves.toEqual({
      path: bin,
      version: "0.2.0",
      source: "flag",
    });
    expect(h.runs).toEqual([{ command: bin, args: ["--version"] }]);
  });

  it("then KOOPLA_HUB_BIN", async () => {
    const bin = file("env/koopla-hub");
    file("path/koopla-hub");
    const h = host({ KOOPLA_HUB_BIN: bin, PATH: join(root, "path") });
    await expect(findBinary(h, undefined)).resolves.toMatchObject({
      path: bin,
      source: "env",
    });
  });

  it("then the PATH, in order, skipping what isn't executable or absolute", async () => {
    file("first/koopla-hub", false);
    const bin = file("second/koopla-hub");
    file("third/koopla-hub");
    file("home/.local/bin/koopla-hub");
    const PATH = [
      "relative",
      join(root, "first"),
      join(root, "second"),
      join(root, "third"),
    ].join(":");
    await expect(findBinary(host({ PATH }), undefined)).resolves.toMatchObject({
      path: bin,
      source: "path",
    });
  });

  it("then ~/.local/bin, where install.sh puts it", async () => {
    const bin = file("home/.local/bin/koopla-hub");
    await expect(
      findBinary(host({ PATH: join(root, "empty") }), undefined),
    ).resolves.toMatchObject({ path: bin, source: "install_dir" });
  });

  it("lists every place it looked when there is none", async () => {
    const error = await findBinary(
      host({ PATH: [join(root, "a"), join(root, "b")].join(":") }),
      undefined,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HubBinaryMissingError);
    expect((error as HubBinaryMissingError).details).toEqual({
      searched: [
        join(root, "a", "koopla-hub"),
        join(root, "b", "koopla-hub"),
        join(root, "home", ".local", "bin", "koopla-hub"),
      ],
    });
  });

  it.each([
    ["--bin", (missing: string) => [{}, missing] as const],
    [
      "KOOPLA_HUB_BIN",
      (missing: string) => [{ KOOPLA_HUB_BIN: missing }, undefined] as const,
    ],
  ])("refuses a %s that isn't a file", async (name, given) => {
    file("home/.local/bin/koopla-hub");
    const [env, flag] = given(join(root, "nowhere"));
    const error = await findBinary(host({ ...env }), flag).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(BadArgumentError);
    expect((error as BadArgumentError).details).toEqual({ argument: name });
  });

  it("refuses a folder given as --bin", async () => {
    mkdirSync(join(root, "project", "dir"), { recursive: true });
    await expect(findBinary(host({}), "dir")).rejects.toBeInstanceOf(
      BadArgumentError,
    );
  });

  it.each<readonly [string, ExecResult, Record<string, unknown>]>([
    [
      "exits non-zero",
      { exitCode: 2, output: "flag provided but not defined: -version\n" },
      {
        reason: "exit",
        exit_code: 2,
        output: ["flag provided but not defined: -version"],
      },
    ],
    [
      "prints something else",
      { exitCode: 0, output: "Python 3.12.1\n" },
      { reason: "output", output: ["Python 3.12.1"] },
    ],
    [
      "prints a hub line among others",
      { exitCode: 0, output: "hello\nkoopla-hub 0.2.0\n" },
      { reason: "output", output: ["hello", "koopla-hub 0.2.0"] },
    ],
  ])("refuses a binary that %s", async (_, answer, details) => {
    const bin = file("home/.local/bin/koopla-hub");
    const error = await findBinary(host({}, answer), undefined).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HubBinaryInvalidError);
    expect((error as HubBinaryInvalidError).details).toEqual({
      binary: bin,
      ...details,
    });
  });

  it("refuses a binary that doesn't answer in time", async () => {
    file("home/.local/bin/koopla-hub");
    const error = await findBinary(host({}, "hang"), undefined, 20).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HubBinaryInvalidError);
    expect((error as HubBinaryInvalidError).details["reason"]).toBe("timeout");
  });
});

describe.runIf(!posix)("findBinary on Windows", () => {
  it("tries each PATHEXT extension in each folder of Path", async () => {
    file("first/koopla-hub.cmd");
    const bin = file("second/koopla-hub.exe");
    const h = host({
      Path: [join(root, "first"), join(root, "second")].join(";"),
      PATHEXT: ".EXE;.BAT",
    });
    await expect(findBinary(h, undefined)).resolves.toMatchObject({
      path: bin,
      source: "path",
    });
    expect(h.runs[0]?.command).toBe("powershell.exe");
  });
});

describe("versionsDiffer", () => {
  it.each([
    ["0.2.0", "0.2.0", false],
    ["0.2.0", "0.2.1", true],
    ["dev", "0.2.0", false],
    ["0.2.0", "0.0.0", false],
    ["0.0.0-abc123", "0.2.0", false],
  ])("hub %s, cli %s: %s", (hub, cli, differ) => {
    expect(versionsDiffer(hub, cli)).toBe(differ);
  });
});

describe("lastLines", () => {
  it("keeps the last five lines that say something", () => {
    expect(lastLines("1\n2\n\n3\r\n4\n5\n6\n  \n")).toEqual([
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
    expect(lastLines("")).toEqual([]);
  });
});
