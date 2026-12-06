// A manifest that breaks one of manifest.schema.json's patterns gets a message
// a person can act on, not the regular expression (BORG-451).
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifestSchema from "../manifest.schema.json" with { type: "json" };
import { isObject, pointer, resolve } from "../src/jsonpointer.js";
import { manifestPatterns, patternMessages } from "../src/patterns.js";
import { schemaProblems } from "../src/problems.js";
import { actionInput, checkManifest } from "../src/validate.js";

interface Case {
  readonly error: { readonly code: string; readonly at: string };
  readonly document: unknown;
}

const invalid = new URL("../fixtures/manifests/invalid/", import.meta.url);

function fixture(name: string): Case {
  return JSON.parse(readFileSync(new URL(name, invalid), "utf8")) as Case;
}

function problemsOf(doc: unknown): readonly { at: string; message: string }[] {
  const result = checkManifest(doc);
  if (result.ok) {
    throw new Error("want problems");
  }
  return result.problems;
}

/** The pointer of every subschema in schema that has a pattern. */
function patterned(schema: unknown, at = ""): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap((item, i) =>
      patterned(item, at + pointer(String(i))),
    );
  }
  if (!isObject(schema)) {
    return [];
  }
  const here = typeof schema["pattern"] === "string" ? [at] : [];
  return [
    ...here,
    ...Object.entries(schema).flatMap(([key, value]) =>
      patterned(value, at + pointer(key)),
    ),
  ];
}

describe("manifestPatterns", () => {
  it("has a message for every pattern in manifest.schema.json", () => {
    const patterns = patterned(manifestSchema).map((at) => {
      const found = resolve(manifestSchema, at);
      return found.found ? (found.value as { pattern: string }).pattern : at;
    });

    expect(patterns.length).toBeGreaterThan(0);
    expect([...manifestPatterns.keys()].sort()).toEqual([...patterns].sort());
  });

  // One fixture in spec/fixtures per mapped pattern. A name that breaks its
  // pattern is reported at the member, through propertyNames.
  it.each([
    ["version-not-semver.json", "must be a semver version, such as 1.2.0"],
    [
      "group-leading-space.json",
      "must have no control characters and no white space at either end",
    ],
    [
      "transport-url-not-http.json",
      "must be an http or https URL without spaces, such as https://invoicer.example/koopla",
    ],
    [
      "app-uppercase.json",
      "must be lowercase letters and digits joined by single hyphens, starting with a letter, such as crm-sync",
    ],
    [
      "action-name-camel-case.json",
      "must be snake_case, starting with a letter, such as void_invoice",
    ],
    [
      "event-name-without-dot.json",
      "must be two snake_case parts joined by a dot, such as invoice.paid",
    ],
    [
      "schema-name-with-hyphen.json",
      "must be letters, digits and underscores, starting with a letter, such as Invoice",
    ],
    [
      "ref-outside-schemas.json",
      "must point into this manifest's schemas, such as #/schemas/Invoice",
    ],
  ])("%s: %s", (name, message) => {
    const { error, document } = fixture(name);

    expect(problemsOf(document)).toContainEqual({
      code: error.code,
      at: error.at,
      message,
    });
  });

  it("leaves no regular expression in any invalid manifest's problems", () => {
    const names = readdirSync(invalid).filter((name) => name.endsWith(".json"));

    for (const name of names) {
      const result = checkManifest(fixture(name).document);
      const messages = result.ok ? [] : result.problems.map((p) => p.message);
      expect(messages, name).not.toContainEqual(
        expect.stringContaining("must match pattern"),
      );
    }
  });
});

describe("pattern fallback", () => {
  it("keeps the generic message for a pattern in an app's own schema", () => {
    const result = checkManifest({
      koopla: "0.1",
      app: "forms",
      version: "1.0.0",
      transport: { kind: "websocket" },
      actions: {
        submit: {
          input: {
            type: "object",
            properties: { code: { type: "string", pattern: "^[0-9]+$" } },
          },
          output: true,
        },
      },
    });
    if (!result.ok) {
      throw new Error("want a valid manifest");
    }

    expect(result.manifest.check(actionInput("submit"), { code: "x" })).toEqual(
      [
        {
          code: "schema",
          at: "/code",
          message: 'must match pattern "^[0-9]+$"',
        },
      ],
    );
  });

  it("keeps the generic message for a pattern the table doesn't hold", () => {
    const problems = schemaProblems(
      [
        {
          keyword: "pattern",
          instancePath: "/version",
          schemaPath: "#/properties/version/pattern",
          params: { pattern: "^v[0-9]+$" },
          message: 'must match pattern "^v[0-9]+$"',
        },
      ],
      manifestPatterns,
    );

    expect(problems).toEqual([
      {
        code: "schema",
        at: "/version",
        message: 'must match pattern "^v[0-9]+$"',
      },
    ]);
  });

  it("keeps the generic message for a name that breaks propertyNames otherwise", () => {
    expect(problemsOf(fixture("action-name-too-long.json").document)).toEqual([
      expect.objectContaining({ message: "property name must be valid" }),
    ]);
  });
});

describe("patternMessages", () => {
  it("throws when a key doesn't name a subschema with a pattern", () => {
    expect(() =>
      patternMessages(manifestSchema, { "/properties/koopla": "x" }),
    ).toThrow('no pattern at "/properties/koopla" in manifest.schema.json');
    expect(() =>
      patternMessages(manifestSchema, { "/properties/nope": "x" }),
    ).toThrow('no pattern at "/properties/nope" in manifest.schema.json');
  });
});
