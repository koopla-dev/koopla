import { checkManifest } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import { AdapterError, AdapterErrors } from "../src/errors.js";
import { generate } from "../src/generate.js";
import { Folder, folderOf } from "./support.js";

const noFetch: typeof fetch = () =>
  Promise.reject(new Error("no network in this test"));

async function generated(folder: Folder, check = false): Promise<string[]> {
  const lines: string[] = [];
  await generate({
    files: folder,
    fetch: noFetch,
    configPath: "koopla-openapi.json",
    check,
    out: (line) => lines.push(line),
  });
  return lines;
}

async function failed(folder: Folder, check = false): Promise<unknown> {
  try {
    await generated(folder, check);
  } catch (error) {
    return error;
  }
  throw new Error("generate did not fail");
}

describe("generate", () => {
  it("writes koopla.json at version 0.1.0, and says what it wrote", async () => {
    const folder = folderOf("path-query-array");
    const lines = await generated(folder);

    const text = folder.files.get("koopla.json") ?? "";
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "version": "0.1.0",');
    expect(checkManifest(JSON.parse(text)).ok).toBe(true);
    expect(lines).toEqual([
      "✓ Wrote koopla.json: demo 0.1.0, 1 action from openapi.json",
      "  get_item  GET /items/{id}",
    ]);
  });

  it("lines up a line for each action", async () => {
    const lines = await generated(folderOf("no-body-no-params"));
    expect(lines).toEqual([
      "✓ Wrote koopla.json: demo 0.1.0, 2 actions from openapi.json",
      "  health       GET /health",
      "  health_head  HEAD /health",
    ]);
  });

  it("writes nothing when koopla.json already says the same", async () => {
    const folder = folderOf("path-query-array");
    await generated(folder);
    folder.written.length = 0;
    const lines = await generated(folder);
    expect(folder.written).toEqual([]);
    expect(lines[0]).toBe(
      "✓ koopla.json is up to date: demo 0.1.0, 1 action from openapi.json",
    );
  });

  it("doesn't rewrite a koopla.json that only differs in how it is formatted", async () => {
    const folder = folderOf("path-query-array");
    await generated(folder);
    const compact = JSON.stringify(
      JSON.parse(folder.files.get("koopla.json") ?? ""),
    );
    folder.files.set("koopla.json", compact);
    folder.written.length = 0;
    await generated(folder);
    expect(folder.written).toEqual([]);
    expect(folder.files.get("koopla.json")).toBe(compact);
  });

  it("keeps the file's version, and warns when the contract changed under it", async () => {
    const folder = folderOf("path-query-array");
    await generated(folder);
    const manifest = JSON.parse(
      folder.files.get("koopla.json") ?? "",
    ) as Record<string, unknown>;
    manifest["version"] = "2.3.0";
    manifest["actions"] = {};
    folder.files.set("koopla.json", JSON.stringify(manifest));

    const lines = await generated(folder);

    expect(lines).toEqual([
      "! koopla.json changes, and version is still 2.3.0. If a hub already has 2.3.0, bump version: a major bump if it breaks callers. koopla test says which.",
      "✓ Wrote koopla.json: demo 2.3.0, 1 action from openapi.json",
      "  get_item  GET /items/{id}",
    ]);
    expect(JSON.parse(folder.files.get("koopla.json") ?? "")).toMatchObject({
      version: "2.3.0",
      actions: { get_item: {} },
    });
  });

  it("starts again at 0.1.0 when koopla.json isn't a manifest, with no warning", async () => {
    const folder = folderOf("path-query-array");
    folder.files.set("koopla.json", "not json");
    const lines = await generated(folder);
    expect(lines[0]).toMatch(/^✓ Wrote koopla.json: demo 0\.1\.0/);
  });

  it("says which patterns it left out, and keeps going", async () => {
    const lines = await generated(folderOf("dropped-pattern"));
    expect(lines[0]).toBe(
      '! x: left out the pattern "^(?!x)[a-z]+@" at /actions/x/input/properties/body/properties/email/pattern: it is not a portable pattern: "(?!" at character 2 is a lookahead. The upstream still checks it.',
    );
    expect(lines[1]).toMatch(/^✓ Wrote koopla.json/);
  });

  it("fails with every error of the translation", async () => {
    const error = await failed(folderOf("err-name-collision"));
    expect(error).toBeInstanceOf(AdapterErrors);
    expect((error as AdapterErrors).errors.map((e) => e.code)).toEqual([
      "name_collision",
      "name_collision",
    ]);
  });

  it("fails with config_invalid when there is no config", async () => {
    const error = await failed(new Folder());
    expect(error).toMatchObject({ code: "config_invalid" });
  });

  it("fails with document_unreadable for a document that isn't there", async () => {
    const folder = folderOf("path-query-array");
    folder.files.delete("openapi.json");
    expect(await failed(folder)).toMatchObject({ code: "document_unreadable" });
  });

  it("fails with document_unreadable for a document that isn't JSON or YAML", async () => {
    const folder = folderOf("path-query-array");
    folder.files.set("openapi.json", "{ nope");
    expect(await failed(folder)).toMatchObject({ code: "document_unreadable" });
  });
});

describe("generate --check", () => {
  it("passes when koopla.json matches, and writes nothing", async () => {
    const folder = folderOf("petstore3");
    await generated(folder);
    folder.written.length = 0;
    const lines = await generated(folder, true);
    expect(lines[0]).toMatch(
      /^✓ koopla.json is up to date: petstore 0\.1\.0, 7 actions/,
    );
    expect(folder.written).toEqual([]);
  });

  it("fails with koopla_json_stale, naming what differs, when the document moved on", async () => {
    const folder = folderOf("path-query-array");
    await generated(folder);
    const document = JSON.parse(folder.files.get("openapi.json") ?? "") as {
      components: {
        schemas: { Item: { properties: Record<string, unknown> } };
      };
    };
    document.components.schemas.Item.properties["price"] = { type: "number" };
    folder.files.set("openapi.json", JSON.stringify(document));
    folder.written.length = 0;

    const error = await failed(folder, true);

    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ code: "koopla_json_stale" });
    expect((error as Error).message).toBe(
      "koopla.json is out of date: schema Item differ. Run koopla-openapi generate.",
    );
    expect(folder.written).toEqual([]);
  });

  it("fails when there is no koopla.json", async () => {
    const error = await failed(folderOf("path-query-array"), true);
    expect(error).toMatchObject({ code: "koopla_json_stale" });
    expect((error as Error).message).toContain("doesn't exist");
  });
});
