// rules/read: finding, parsing and checking the rule files of a folder
// (ADR-0017 §3, §10).
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import * as yaml from "yaml";
import { afterAll, describe, expect, it } from "vitest";
import { parseRule, readRules, type RulesRead } from "../../src/rules/index.js";
import { cleanApps, tempDir, write } from "../support/apps.js";

afterAll(cleanApps);

const INVOICE = `rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.email
  amount: $.total
`;
const NOTES_JSON = `{
  "rule": "notes-to-crm",
  "on": "notes.note.created",
  "call": "crm.add_notes"
}
`;

/** Reads a folder made of files, from a root of root. */
async function readFolder(
  files: Readonly<Record<string, string>>,
  options: { readonly folder?: string; readonly root?: string } = {},
): Promise<RulesRead> {
  const dir = tempDir();
  for (const [path, text] of Object.entries(files)) write(dir, path, text);
  const folder = options.folder ?? "rules";
  return readRules({
    path: join(dir, folder),
    shown: `${folder}/`,
    root: join(dir, options.root ?? ""),
  });
}

function read(result: RulesRead) {
  if (result.kind !== "read") throw new Error(JSON.stringify(result));
  return result.files;
}

describe("readRules", () => {
  it("reads every rule file recursively, sorted by path, skipping dotfiles and other files", async () => {
    const files = read(
      await readFolder({
        "rules/b.yaml": INVOICE.replace("invoice-on-order", "b"),
        "rules/a/notes.json": NOTES_JSON,
        "rules/c.yml": INVOICE.replace("invoice-on-order", "c"),
        "rules/README.md": "# rules",
        "rules/.draft.yaml": "not: [valid",
        "rules/.hidden/x.yaml": "not: [valid",
        "rules/notes.txt": "x",
      }),
    );
    expect(files.map((f) => [f.file, f.source, f.id])).toEqual([
      ["rules/a/notes.json", "rules/a/notes.json", "notes-to-crm"],
      ["rules/b.yaml", "rules/b.yaml", "b"],
      ["rules/c.yml", "rules/c.yml", "c"],
    ]);
  });

  it("reads on: as the key on, in YAML 1.2", async () => {
    const [file] = read(await readFolder({ "rules/a.yaml": INVOICE }));
    expect(file?.document).toEqual({
      rule: "invoice-on-order",
      on: "shop.order.paid",
      call: "invoicer.create_invoice",
      map: { billTo: "$.customer.email", amount: "$.total" },
    });
  });

  it("gives sources from the git root, whatever folder the command ran in", async () => {
    const files = read(
      await readFolder(
        { "app/rules/a.yaml": INVOICE },
        { folder: "app/rules", root: "" },
      ),
    );
    expect(files[0]?.source).toBe("app/rules/a.yaml");
  });

  it("follows symlinked files, not symlinked folders", async () => {
    const dir = tempDir();
    write(dir, "elsewhere/a.yaml", INVOICE);
    write(
      dir,
      "elsewhere/more/b.yaml",
      INVOICE.replace("invoice-on-order", "b"),
    );
    write(dir, "rules/.keep", "");
    symlinkSync(join(dir, "elsewhere/a.yaml"), join(dir, "rules/a.yaml"));
    symlinkSync(join(dir, "elsewhere/more"), join(dir, "rules/more"), "dir");
    const files = read(
      await readRules({ path: join(dir, "rules"), shown: "rules/", root: dir }),
    );
    expect(files.map((f) => f.id)).toEqual(["invoice-on-order"]);
  });

  it("reads an empty folder as an empty set", async () => {
    expect(await readFolder({ "rules/.keep": "" })).toEqual({
      kind: "read",
      files: [],
    });
  });

  it("reports every unreadable file at once, with its line and column", async () => {
    const result = await readFolder({
      "rules/a.yaml": "rule: a\non: x: y\n",
      "rules/b.json": '{"rule": "b",, }',
      "rules/c.yaml": INVOICE,
    });
    expect(result.kind).toBe("unreadable");
    if (result.kind !== "unreadable") return;
    expect(result.files.map((f) => [f.kind, f.file, f.line])).toEqual([
      ["syntax", "rules/a.yaml", 2],
      ["syntax", "rules/b.json", 1],
    ]);
    expect(result.files[1]).toMatchObject({ format: "json" });
  });

  it("refuses more than one document in a file, at the second ---", async () => {
    const result = await readFolder({
      "rules/digests.yaml": `---\n${INVOICE}---\n${INVOICE}`,
    });
    expect(result).toEqual({
      kind: "unreadable",
      files: [
        {
          kind: "documents",
          file: "rules/digests.yaml",
          count: 2,
          line: 8,
          column: 1,
        },
      ],
    });
  });

  it("refuses duplicate keys", async () => {
    const result = await readFolder({
      "rules/a.yaml": `${INVOICE}rule: again\n`,
    });
    expect(result.kind).toBe("unreadable");
  });

  it("checks each rule with the spec's checker, giving each problem its line", async () => {
    const result = await readFolder({
      "rules/digest.yaml": `rule: digest
call: mailer.send_digest
retry:
  attempts: 3
  delay: 5
`,
    });
    expect(result.kind).toBe("invalid");
    if (result.kind !== "invalid") return;
    expect(
      result.problems.map((p) => [p.file, p.code, p.at, p.line, p.column]),
    ).toEqual(
      expect.arrayContaining([["rules/digest.yaml", "schema", "", 1, 1]]),
    );
    expect(result.problems.every((p) => p.file === "rules/digest.yaml")).toBe(
      true,
    );
  });
});

describe("parseRule", () => {
  it("reads JSON with the same parser", () => {
    const parsed = parseRule(yaml, NOTES_JSON, ".json");
    expect(parsed.kind).toBe("parsed");
    if (parsed.kind === "parsed")
      expect(parsed.locate("/call")).toEqual({ line: 4, column: 11 });
  });

  it("reads an empty file as null, which the checker refuses", () => {
    const parsed = parseRule(yaml, "", ".yaml");
    expect(parsed).toMatchObject({ kind: "parsed", document: null });
  });
});
