// pair's files: planning .env.local and .gitignore, asking git, and writing
// atomically (ADR-0016 §5, §6, §9).
import { chmodSync, lstatSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { planEnvFile } from "../../src/commands/pair/env-file.js";
import { parseEnvFile } from "../../src/env-file.js";
import {
  unwritable,
  writeAtomic,
} from "../../src/commands/shared/pairing-files.js";
import {
  askGit,
  planGitignore,
} from "../../src/commands/shared/pairing-gitignore.js";
import type { Exec } from "../../src/router/index.js";
import { cleanApps, read, tempDir, write } from "../support/apps.js";
import { OLD_SECRET, SECRET } from "../support/hub.js";

const LOCAL = "http://localhost:7400";
const REMOTE = "https://hub.acme.internal";
const plan = (text: string | undefined, hub = LOCAL) =>
  planEnvFile(parseEnvFile(text), SECRET, hub);

afterAll(cleanApps);

describe("planEnvFile", () => {
  it("creates the file with the token", () => {
    expect(plan(undefined)).toEqual({
      text: `KOOPLA_TOKEN=${SECRET}\n`,
      change: "created",
      variables: ["KOOPLA_TOKEN"],
      replaced: { kind: "none" },
    });
  });

  it("appends, after a newline when the file has none at its end", () => {
    expect(plan("A=1\n").text).toBe(`A=1\nKOOPLA_TOKEN=${SECRET}\n`);
    expect(plan("A=1").text).toBe(`A=1\nKOOPLA_TOKEN=${SECRET}\n`);
    expect(plan("").text).toBe(`KOOPLA_TOKEN=${SECRET}\n`);
  });

  it("replaces every line in place, keeping export and every other byte", () => {
    // The last line wins, as Node's parseEnv reads it.
    const text = `# keys\nKOOPLA_TOKEN=x\nB=2\nexport   KOOPLA_TOKEN = ${OLD_SECRET}\n`;
    expect(plan(text)).toMatchObject({
      text: `# keys\nKOOPLA_TOKEN=${SECRET}\nB=2\nexport KOOPLA_TOKEN=${SECRET}\n`,
      change: "updated",
      replaced: { kind: "app-token", prefix: "kpl_live_9c1e" },
    });
  });

  it("keeps CRLF, and a missing final newline when nothing is appended", () => {
    expect(plan(`A=1\r\nKOOPLA_TOKEN=${OLD_SECRET}\r\n`).text).toBe(
      `A=1\r\nKOOPLA_TOKEN=${SECRET}\r\n`,
    );
    expect(plan(`KOOPLA_TOKEN=${OLD_SECRET}`).text).toBe(
      `KOOPLA_TOKEN=${SECRET}`,
    );
    expect(plan("A=1\r\n").text).toBe(`A=1\r\nKOOPLA_TOKEN=${SECRET}\r\n`);
  });

  it("shows no prefix for a value that isn't an app token", () => {
    expect(plan("KOOPLA_TOKEN=changeme\n").replaced).toEqual({ kind: "other" });
    expect(plan('KOOPLA_TOKEN="kpl_live_short"\n').replaced).toEqual({
      kind: "other",
    });
    expect(plan("KOOPLA_TOKEN=\n").replaced).toEqual({ kind: "none" });
  });

  it("writes KOOPLA_HUB for a hub that isn't the default, or when the line is there", () => {
    expect(plan(undefined, REMOTE)).toMatchObject({
      text: `KOOPLA_TOKEN=${SECRET}\nKOOPLA_HUB=${REMOTE}\n`,
      variables: ["KOOPLA_TOKEN", "KOOPLA_HUB"],
    });
    expect(plan(`KOOPLA_HUB=${REMOTE}\n`).text).toBe(
      `KOOPLA_HUB=${LOCAL}\nKOOPLA_TOKEN=${SECRET}\n`,
    );
    expect(plan("A=1\n").variables).toEqual(["KOOPLA_TOKEN"]);
  });
});

describe("askGit and planGitignore", () => {
  const exec =
    (tracked: number, ignored: number): Exec =>
    (_, args) =>
      Promise.resolve({
        exitCode: args[0] === "ls-files" ? tracked : ignored,
        output: "",
      });
  const signal = new AbortController().signal;
  const ask = (tracked: number, ignored: number) =>
    askGit(exec(tracked, ignored), "/app", ".env.local", signal);

  it.each([
    [0, 0, "tracked"],
    [1, 0, "ignored"],
    [1, 1, "not-ignored"],
    [128, 0, "no-repository"],
    [127, 0, "no-repository"],
    [1, 128, "no-repository"],
  ] as const)("ls-files %i, check-ignore %i: %s", async (t, i, kind) => {
    expect(await ask(t, i)).toEqual({ kind });
  });

  it("asks with the ADR's commands, in the app root", async () => {
    const calls: unknown[] = [];
    await askGit(
      (command, args, options) => {
        calls.push([command, args, options.cwd]);
        return Promise.resolve({ exitCode: 1, output: "" });
      },
      "/app",
      ".env.local",
      signal,
    );
    expect(calls).toEqual([
      ["git", ["ls-files", "--error-unmatch", "--", ".env.local"], "/app"],
      ["git", ["check-ignore", "-q", "--no-index", "--", ".env.local"], "/app"],
    ]);
  });

  it.each([
    [{ kind: "ignored" }, "node_modules\n", { change: "unchanged" }],
    [
      { kind: "not-ignored" },
      "node_modules\n!.env.local\n",
      { change: "updated", text: "node_modules\n!.env.local\n.env.local\n" },
    ],
    [
      { kind: "not-ignored" },
      "node_modules",
      { change: "updated", text: "node_modules\n.env.local\n" },
    ],
    [
      { kind: "not-ignored" },
      "a\r\n",
      { change: "updated", text: "a\r\n.env.local\r\n" },
    ],
    [
      { kind: "not-ignored" },
      undefined,
      { change: "created", text: ".env.local\n" },
    ],
    [{ kind: "no-repository" }, "/.env.local\n", { change: "unchanged" }],
    [{ kind: "no-repository" }, " .env.local \n", { change: "unchanged" }],
    [
      { kind: "no-repository" },
      ".env*.local\n",
      { change: "updated", text: ".env*.local\n.env.local\n" },
    ],
    [
      { kind: "no-repository" },
      undefined,
      { change: "created", text: ".env.local\n" },
    ],
  ] as const)("%o with %j", (answer, current, expected) => {
    expect(planGitignore(answer, current, ".env.local")).toEqual(expected);
  });
});

describe("writing", () => {
  it("creates a new file with the mode given", async () => {
    const dir = tempDir();
    await writeAtomic(join(dir, ".env.local"), "A=1\n", 0o600);
    expect(statSync(join(dir, ".env.local")).mode & 0o777).toBe(0o600);
  });

  it("keeps an existing file's mode", async () => {
    const dir = tempDir();
    write(dir, ".env.local", "A=1\n");
    chmodSync(join(dir, ".env.local"), 0o640);
    await writeAtomic(join(dir, ".env.local"), "B=2\n", 0o600);
    expect(read(dir, ".env.local")).toBe("B=2\n");
    expect(statSync(join(dir, ".env.local")).mode & 0o777).toBe(0o640);
  });

  it("writes through a symlink to its target", async () => {
    const dir = tempDir();
    write(dir, "real.env", "A=1\n");
    symlinkSync(join(dir, "real.env"), join(dir, ".env.local"));
    await writeAtomic(join(dir, ".env.local"), "B=2\n", 0o600);
    expect(lstatSync(join(dir, ".env.local")).isSymbolicLink()).toBe(true);
    expect(read(dir, "real.env")).toBe("B=2\n");
  });

  it("says why a file can't be written", async () => {
    const dir = tempDir();
    expect(await unwritable(dir, ".env.local")).toBeUndefined();
    write(dir, "sub/x", "");
    expect(await unwritable(dir, "sub")).toBe("folder");
    write(dir, ".env.local", "");
    chmodSync(join(dir, ".env.local"), 0o444);
    expect(await unwritable(dir, ".env.local")).toBe("read-only");
    chmodSync(join(dir, ".env.local"), 0o644);
    chmodSync(dir, 0o555);
    try {
      expect(await unwritable(dir, ".gitignore")).toBe("folder-read-only");
      expect(await unwritable(dir, ".env.local")).toBe("folder-read-only");
    } finally {
      chmodSync(dir, 0o755);
    }
  });
});
