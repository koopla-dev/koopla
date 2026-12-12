// .env.local's dev block (ADR-0033 §4): koopla dev writes its values in
// place with ADR-0016 §5's rule and one comment line saying what it
// replaced; putting back restores what is still its own and removes the
// line. Pure, then one atomic write.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseEnvFile,
  putBackDevBlock,
  readDevBlock,
  writeDevBlock,
  writeEnvFile,
} from "../src/env-file.js";

const DEV = `kpl_live_${"d".repeat(64)}`;
const REAL = `kpl_live_${"a".repeat(64)}`;
const LINE =
  "# koopla dev (pid 4242) puts back what it replaced when it quits: ";

describe("writeDevBlock", () => {
  it("replaces the token in place and appends the comment line", () => {
    const before = `APP=shop\nKOOPLA_TOKEN=${REAL}\nPORT=3000\n`;
    const { text, block } = writeDevBlock(
      before,
      { token: DEV, hub: "http://localhost:7400" },
      4242,
    );
    expect(text).toBe(
      `APP=shop\nKOOPLA_TOKEN=${DEV}\nPORT=3000\n${LINE}{"wrote":{"KOOPLA_TOKEN":"${DEV}"},"saved":{"KOOPLA_TOKEN":"${REAL}"}}\n`,
    );
    expect(block).toEqual({
      pid: 4242,
      wrote: { KOOPLA_TOKEN: DEV },
      saved: { KOOPLA_TOKEN: REAL },
    });
    expect(readDevBlock(text)).toEqual(block);
  });

  it("writes KOOPLA_HUB for another port, saving null for what the file lacked", () => {
    const { text } = writeDevBlock(
      undefined,
      { token: DEV, hub: "http://localhost:7411" },
      4242,
    );
    expect(text).toBe(
      `KOOPLA_TOKEN=${DEV}\nKOOPLA_HUB=http://localhost:7411\n${LINE}{"wrote":{"KOOPLA_TOKEN":"${DEV}","KOOPLA_HUB":"http://localhost:7411"},"saved":{"KOOPLA_TOKEN":null,"KOOPLA_HUB":null}}\n`,
    );
    expect(parseEnvFile(text).values).toEqual({
      KOOPLA_TOKEN: DEV,
      KOOPLA_HUB: "http://localhost:7411",
    });
  });

  it("writes KOOPLA_HUB on 7400 too when the file has the line, keeping export", () => {
    const before = `export KOOPLA_HUB=https://hub.acme.internal\nexport KOOPLA_TOKEN=${REAL}`;
    const { text, block } = writeDevBlock(
      before,
      { token: DEV, hub: "http://localhost:7400" },
      4242,
    );
    expect(text.split("\n").slice(0, 2)).toEqual([
      "export KOOPLA_HUB=http://localhost:7400",
      `export KOOPLA_TOKEN=${DEV}`,
    ]);
    expect(block.saved).toEqual({
      KOOPLA_TOKEN: REAL,
      KOOPLA_HUB: "https://hub.acme.internal",
    });
  });

  it("puts back a block left by a koopla dev that died before writing its own", () => {
    const original = `KOOPLA_TOKEN=${REAL}\n`;
    const crashed = writeDevBlock(
      original,
      { token: `kpl_live_${"e".repeat(64)}`, hub: "http://localhost:7411" },
      3999,
    ).text;
    const { text, block } = writeDevBlock(
      crashed,
      { token: DEV, hub: "http://localhost:7400" },
      4242,
    );
    expect(block).toEqual({
      pid: 4242,
      wrote: { KOOPLA_TOKEN: DEV },
      saved: { KOOPLA_TOKEN: REAL },
    });
    expect(text.match(/^# koopla dev/gmu)).toHaveLength(1);
    expect(putBackDevBlock(text)).toBe(original);
  });
});

describe("putBackDevBlock", () => {
  it.each([
    ["no file", undefined, ""],
    ["a token", `KOOPLA_TOKEN=${REAL}\n`, undefined],
    [
      "a token and a hub, with export, comments and blank lines",
      `# app\n\nexport KOOPLA_TOKEN=${REAL}\nKOOPLA_HUB=https://hub.acme.internal\nPORT=3000\n`,
      undefined,
    ],
    ["no final newline", `PORT=3000\nKOOPLA_TOKEN=${REAL}`, undefined],
    ["other variables only", "PORT=3000\n", undefined],
  ])("restores %s exactly", (_name, original, expected) => {
    for (const hub of ["http://localhost:7400", "http://localhost:7411"]) {
      const { text } = writeDevBlock(original, { token: DEV, hub }, 4242);
      expect(putBackDevBlock(text)).toBe(expected ?? original);
    }
  });

  it("leaves a value someone changed meanwhile, and still removes the line", () => {
    const { text } = writeDevBlock(
      `KOOPLA_TOKEN=${REAL}\nKOOPLA_HUB=https://hub.acme.internal\n`,
      { token: DEV, hub: "http://localhost:7411" },
      4242,
    );
    const paired = text.replace(DEV, `kpl_live_${"b".repeat(64)}`);
    expect(putBackDevBlock(paired)).toBe(
      `KOOPLA_TOKEN=kpl_live_${"b".repeat(64)}\nKOOPLA_HUB=https://hub.acme.internal\n`,
    );
  });

  it("keeps a CRLF file CRLF", () => {
    const original = `APP=shop\r\nKOOPLA_TOKEN=${REAL}\r\n`;
    const { text } = writeDevBlock(
      original,
      { token: DEV, hub: "http://localhost:7411" },
      4242,
    );
    expect(text.split("\r\n")).toHaveLength(5);
    expect(text.replaceAll("\r\n", "")).not.toContain("\n");
    expect(putBackDevBlock(text)).toBe(original);
  });

  it("quotes a saved value that needs it", () => {
    const original = 'KOOPLA_TOKEN="has a # and spaces"\n';
    const { text } = writeDevBlock(
      original,
      { token: DEV, hub: "http://localhost:7400" },
      4242,
    );
    const back = putBackDevBlock(text);
    expect(parseEnvFile(back).values).toEqual({
      KOOPLA_TOKEN: "has a # and spaces",
    });
  });

  it("changes nothing without a block", () => {
    expect(putBackDevBlock(`KOOPLA_TOKEN=${REAL}\n`)).toBe(
      `KOOPLA_TOKEN=${REAL}\n`,
    );
  });
});

describe("readDevBlock", () => {
  it("is undefined without a block, or with one that isn't koopla dev's", () => {
    expect(readDevBlock(undefined)).toBeUndefined();
    expect(readDevBlock("PORT=3000\n")).toBeUndefined();
    expect(readDevBlock(`${LINE}{not json}\n`)).toBeUndefined();
    expect(
      readDevBlock(`${LINE}{"wrote":{"OTHER":"x"},"saved":{}}\n`),
    ).toBeUndefined();
  });
});

describe("writeEnvFile", () => {
  const posix = process.platform !== "win32";
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "koopla-env-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("writes the bytes given, 0600, leaving no temp file", async () => {
    await writeEnvFile(root, "A=1\r\n");
    expect(readFileSync(join(root, ".env.local"), "utf8")).toBe("A=1\r\n");
    if (posix)
      expect(statSync(join(root, ".env.local")).mode & 0o777).toBe(0o600);
    writeFileSync(join(root, ".env.local"), "A=1\n", { mode: 0o600 });
    await writeEnvFile(root, "A=2\n");
    expect(readFileSync(join(root, ".env.local"), "utf8")).toBe("A=2\n");
    if (posix)
      expect(statSync(join(root, ".env.local")).mode & 0o777).toBe(0o600);
    expect(readdirSync(root)).toEqual([".env.local"]);
  });
});
