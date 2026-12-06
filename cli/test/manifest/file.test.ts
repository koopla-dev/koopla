// koopla.json on disk (ADR-0014 §5): a rewrite keeps the file's indent, line
// endings and final newline, and reading tells each way it can fail apart.
import { afterAll, describe, expect, it } from "vitest";
import {
  DEFAULT_FORMAT,
  readManifest,
  writeManifest,
} from "../../src/manifest/index.js";
import { cleanApps, read, tempDir, write } from "../support/apps.js";

const DOC = {
  koopla: "0.1",
  app: "shop",
  version: "1.0.0",
  transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
  actions: {},
  events: {},
};

afterAll(cleanApps);

describe("koopla.json's format", () => {
  it.each([
    ["two spaces, LF", "  ", "\n", true],
    ["four spaces, LF, no final newline", "    ", "\n", false],
    ["tabs, CRLF", "\t", "\r\n", true],
  ] as const)("keeps %s", async (_, indent, eol, finalNewline) => {
    const app = tempDir();
    const text = JSON.stringify(DOC, null, indent).replaceAll("\n", eol);
    write(app, "koopla.json", finalNewline ? `${text}${eol}` : text);
    const found = await readManifest(app);
    if (found.kind !== "found") throw new Error(found.kind);
    expect(found.format).toEqual({ indent, eol, finalNewline });
    await writeManifest(app, found.document, found.format);
    expect(read(app, "koopla.json")).toBe(
      finalNewline ? `${text}${eol}` : text,
    );
  });

  it("writes two spaces, LF and a final newline by default", async () => {
    const app = tempDir();
    await writeManifest(app, DOC, DEFAULT_FORMAT);
    expect(read(app, "koopla.json")).toBe(`${JSON.stringify(DOC, null, 2)}\n`);
  });
});

describe("reading koopla.json", () => {
  it("is missing", async () => {
    expect(await readManifest(tempDir())).toEqual({ kind: "missing" });
  });

  it("is YAML only", async () => {
    const app = tempDir();
    write(app, "koopla.yml", "koopla: '0.1'\n");
    expect(await readManifest(app)).toEqual({
      kind: "yaml",
      file: "koopla.yml",
    });
  });

  it("isn't JSON: where it stops", async () => {
    const app = tempDir();
    write(app, "koopla.json", '{\n  "koopla": "0.1",\n  "app" "shop"\n}\n');
    expect(await readManifest(app)).toMatchObject({
      kind: "not-json",
      line: 3,
      column: 9,
    });
  });

  it("fails the spec's checker: its problems, unchanged", async () => {
    const app = tempDir();
    write(app, "koopla.json", JSON.stringify({ ...DOC, app: "Shop" }));
    const found = await readManifest(app);
    expect(found.kind).toBe("invalid");
    expect(found).toMatchObject({ problems: [{ at: "/app" }] });
  });
});
