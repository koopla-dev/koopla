// A manifest that breaks one of manifest.schema.json's patterns gets a message
// a person can act on, not the regular expression (BORG-451). So does a name
// that breaks a length limit, not "property name must be valid" (BORG-454),
// and any other value that breaks a length limit (BORG-455). The Go checker
// gives the same messages (BORG-453).
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifestMessageTable from "../manifest.messages.json" with { type: "json" };
import manifestSchema from "../manifest.schema.json" with { type: "json" };
import { isObject, pointer, resolve } from "../src/jsonpointer.js";
import {
  lengthMessages,
  manifestMessages,
  patternMessages,
} from "../src/messages.js";
import { schemaProblems, type Problem } from "../src/problems.js";
import { actionInput, checkManifest, Code } from "../src/validate.js";

interface Case {
  readonly error: { readonly code: string; readonly at: string };
  readonly document: unknown;
}

const invalid = new URL("../fixtures/manifests/invalid/", import.meta.url);

function fixture(name: string): Case {
  return JSON.parse(readFileSync(new URL(name, invalid), "utf8")) as Case;
}

const fixtures = new URL("../fixtures/", import.meta.url);
const invalidPayloads = new URL("payloads/invalid/", fixtures);

function jsonFiles(dir: URL): string[] {
  return readdirSync(dir).filter((n) => n.endsWith(".json"));
}

/** Checks a payloads/invalid fixture's value against its manifest's schema. */
function payloadProblems(name: string): readonly Problem[] {
  const c = JSON.parse(
    readFileSync(new URL(name, invalidPayloads), "utf8"),
  ) as { manifest: string; schema: string; value: unknown };
  const result = checkManifest(
    JSON.parse(readFileSync(new URL(c.manifest, fixtures), "utf8")),
  );
  if (!result.ok) {
    throw new Error(`${c.manifest} is invalid`);
  }
  return result.manifest.check(c.schema, c.value);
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

/** The subschema at a pointer into manifest.schema.json, through its $ref. */
function subschema(at: string): Record<string, unknown> {
  const found = resolve(manifestSchema, at);
  if (!found.found || !isObject(found.value)) {
    throw new Error(`no subschema at ${at}`);
  }
  const ref = found.value["$ref"];
  return typeof ref === "string" ? subschema(ref.slice(1)) : found.value;
}

/** "<pointer> <keyword>" for every minLength and maxLength in schema. */
function lengthLimited(schema: unknown, at = ""): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap((item, i) =>
      lengthLimited(item, at + pointer(String(i))),
    );
  }
  if (!isObject(schema)) {
    return [];
  }
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "minLength" || key === "maxLength" ? [`${at} ${key}`] : []),
    ...lengthLimited(value, at + pointer(key)),
  ]);
}

/** The pointer of every propertyNames subschema in schema. */
function propertyNames(schema: unknown, at = ""): string[] {
  if (!isObject(schema)) {
    return [];
  }
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "propertyNames" ? [at + pointer(key)] : []),
    ...propertyNames(value, at + pointer(key)),
  ]);
}

const { patterns: manifestPatterns } = manifestMessages;

describe("manifest patterns", () => {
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

// spec/testdata/plain-messages.json lists, for every invalid manifest and
// payload fixture by its path in spec/fixtures, the problems that carry a
// plain message (a pattern's, a length limit's, or several joined by "; "),
// as the Go checker reports them:
// spec/validate/messages_test.go writes it with -update and checks it too. So
// the build fails when the two checkers disagree.
describe("agrees with the Go checker", () => {
  it("gives the same plain messages, at the same places, for every invalid manifest and payload", () => {
    const golden = JSON.parse(
      readFileSync(
        new URL("../testdata/plain-messages.json", import.meta.url),
        "utf8",
      ),
    ) as unknown;
    const patternMessages = new Set<string>(
      Object.values(manifestMessageTable.patterns),
    );
    // Any limit in a length message from the table; messages_test.go matches
    // the same way.
    const lengthWords = Object.values(manifestMessageTable.lengths)
      .flatMap(({ one, other }) => [one, other])
      .map(
        (words) =>
          new RegExp(
            `^${words
              .split("{limit}")
              .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
              .join("[0-9]+")}$`,
          ),
      );
    const isPlain = (message: string): boolean =>
      message
        .split("; ")
        .every(
          (part) =>
            patternMessages.has(part) ||
            lengthWords.some((words) => words.test(part)),
        );
    const got: Record<string, { at: string; message: string }[]> = {};
    const add = (path: string, problems: readonly Problem[]): void => {
      const plain = problems
        .filter((p) => p.code === Code.PatternNotPortable || isPlain(p.message))
        .map(({ at, message }) => ({ at, message }));
      if (plain.length > 0) {
        got[path] = plain;
      }
    };

    for (const name of jsonFiles(invalid)) {
      const result = checkManifest(fixture(name).document);
      add(`manifests/invalid/${name}`, result.ok ? [] : result.problems);
    }
    for (const name of jsonFiles(invalidPayloads)) {
      add(`payloads/invalid/${name}`, payloadProblems(name));
    }

    expect(got).toEqual(golden);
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
      manifestMessages,
    );

    expect(problems).toEqual([
      {
        code: "schema",
        at: "/version",
        message: 'must match pattern "^v[0-9]+$"',
      },
    ]);
  });

  // Every rule manifest.schema.json sets on a name has a plain message (see
  // "name length limits"), so this one is Ajv's errors for a rule it doesn't.
  it("keeps the generic message for a name that breaks propertyNames otherwise", () => {
    const name = "refund";
    const problems = schemaProblems(
      [
        {
          keyword: "enum",
          instancePath: "/actions",
          schemaPath: "#/properties/actions/propertyNames/enum",
          params: { allowedValues: ["void_invoice"] },
          message: "must be equal to one of the allowed values",
          propertyName: name,
        },
        {
          keyword: "propertyNames",
          instancePath: "/actions",
          schemaPath: "#/properties/actions/propertyNames",
          params: { propertyName: name },
          message: "property name must be valid",
        },
      ],
      manifestMessages,
    );

    expect(problems).toEqual([
      {
        code: "schema",
        at: "/actions/refund",
        message: "property name must be valid",
      },
    ]);
  });
});

describe("name length limits", () => {
  // Annotations, and type, which a name (always a string) can't break.
  const cannotFail = new Set(["description", "type"]);

  it("has a plain message for every rule on a name in manifest.schema.json", () => {
    const names = propertyNames(manifestSchema);
    expect(names.length).toBeGreaterThan(0);

    for (const at of names) {
      const schema = subschema(at);
      for (const keyword of Object.keys(schema)) {
        if (cannotFail.has(keyword)) continue;
        if (keyword === "pattern") {
          expect(manifestPatterns.has(String(schema[keyword])), at).toBe(true);
          continue;
        }
        expect(Object.keys(lengthMessages), `${at}: ${keyword}`).toContain(
          keyword,
        );
      }
    }
  });

  // The limit in each message is the one in the schema, never a copy.
  it.each([
    ["action-name-too-long.json", "/$defs/actionName"],
    ["event-name-too-long.json", "/$defs/eventName"],
    ["schema-name-too-long.json", "/$defs/schemaName"],
  ])("%s: says the limit in %s", (name, def) => {
    const { error, document } = fixture(name);
    const limit = subschema(def)["maxLength"];
    expect(typeof limit).toBe("number");

    expect(problemsOf(document)).toEqual([
      {
        code: error.code,
        at: error.at,
        message: `must be at most ${String(limit)} characters`,
      },
    ]);
  });

  it("gives every broken rule of one name in one problem", () => {
    const limit = Number(subschema("/$defs/actionName")["maxLength"]);
    const name = `Void${"X".repeat(limit)}`;
    const document = {
      ...(fixture("action-name-too-long.json").document as object),
      actions: {
        [name]: { input: { type: "object" }, output: true },
      },
    };

    expect(problemsOf(document)).toEqual([
      {
        code: "schema",
        at: pointer("actions", name),
        message: `must be at most ${String(limit)} characters; must be snake_case, starting with a letter, such as void_invoice`,
      },
    ]);
  });

  // The Go checker says it too, at the same place (TestNameLengthMessages).
  it("says the limit for a name in an app's own schema", () => {
    const result = checkManifest({
      koopla: "0.1",
      app: "forms",
      version: "1.0.0",
      transport: { kind: "websocket" },
      actions: {
        submit: {
          input: { type: "object", propertyNames: { maxLength: 3 } },
          output: true,
        },
      },
    });
    if (!result.ok) {
      throw new Error("want a valid manifest");
    }

    expect(result.manifest.check(actionInput("submit"), { abcd: 1 })).toEqual([
      { code: "schema", at: "/abcd", message: "must be at most 3 characters" },
    ]);
  });

  it.each([
    ["minLength", 1, "must be at least 1 character"],
    ["minLength", 3, "must be at least 3 characters"],
    ["maxLength", 1, "must be at most 1 character"],
    ["maxLength", 64, "must be at most 64 characters"],
  ] as const)("%s %d: %s", (keyword, limit, message) => {
    const problems = schemaProblems([
      {
        keyword,
        instancePath: "/schemas",
        schemaPath: `#/$defs/schemaName/${keyword}`,
        params: { limit },
        message: "Ajv's message",
        propertyName: "ab",
      },
      {
        keyword: "propertyNames",
        instancePath: "/schemas",
        schemaPath: "#/properties/schemas/propertyNames",
        params: { propertyName: "ab" },
        message: "property name must be valid",
      },
    ]);

    expect(problems).toEqual([{ code: "schema", at: "/schemas/ab", message }]);
  });
});

describe("length limits", () => {
  // The subschemas that only check names, which "name length limits" covers.
  const nameDefs = new Set(
    propertyNames(manifestSchema).map((at) => {
      const found = resolve(manifestSchema, at);
      const ref =
        found.found && isObject(found.value) ? found.value["$ref"] : undefined;
      return typeof ref === "string" ? ref.slice(1) : at;
    }),
  );
  // One fixture in spec/fixtures per length limit outside a name, the same
  // ones messages_test.go uses.
  const cases: Readonly<Record<string, string>> = {
    "/properties/version maxLength": "version-too-long.json",
    "/properties/group minLength": "group-empty.json",
    "/properties/group maxLength": "group-too-long.json",
    "/$defs/url maxLength": "transport-url-too-long.json",
    "/$defs/appId maxLength": "app-too-long.json",
  };

  it("has a case for every length limit in manifest.schema.json", () => {
    const limits = lengthLimited(manifestSchema).filter(
      (limit) => !nameDefs.has(limit.split(" ")[0] ?? ""),
    );

    expect(limits.length).toBeGreaterThan(0);
    expect(Object.keys(cases).sort()).toEqual([...limits].sort());
  });

  // The limit in each message is the one in the schema, never a copy.
  it.each(Object.entries(cases))("%s: %s", (limit, name) => {
    const [at = "", keyword = ""] = limit.split(" ");
    const n = subschema(at)[keyword];
    if (typeof n !== "number") {
      throw new Error(`${at} has no ${keyword}`);
    }
    const bound = keyword === "minLength" ? "least" : "most";
    const unit = n === 1 ? "character" : "characters";
    const { error, document } = fixture(name);

    expect(problemsOf(document)).toContainEqual({
      code: error.code,
      at: error.at,
      message: `must be at ${bound} ${String(n)} ${unit}`,
    });
  });

  it("keeps Ajv's message for a length limit in an app's own schema", () => {
    const result = checkManifest({
      koopla: "0.1",
      app: "forms",
      version: "1.0.0",
      transport: { kind: "websocket" },
      actions: {
        submit: {
          input: {
            type: "object",
            properties: { code: { type: "string", maxLength: 3 } },
          },
          output: true,
        },
      },
    });
    if (!result.ok) {
      throw new Error("want a valid manifest");
    }

    expect(
      result.manifest.check(actionInput("submit"), { code: "abcd" }),
    ).toEqual([
      {
        code: "schema",
        at: "/code",
        message: "must NOT have more than 3 characters",
      },
    ]);
  });

  it("puts the limit into every length message in manifest.messages.json", () => {
    for (const { one, other } of Object.values(manifestMessageTable.lengths)) {
      expect(one).toContain("{limit}");
      expect(other).toContain("{limit}");
    }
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

// An empty value that breaks minLength shows only the length message: its
// pattern failure at the same place would only repeat that it is empty
// (BORG-456). A value with characters that breaks both shows both.
describe("an empty value", () => {
  it("shows only the length message for an empty group", () => {
    expect(
      problemsOf({
        koopla: "0.1",
        app: "forms",
        version: "1.0.0",
        group: "",
        transport: { kind: "websocket" },
      }),
    ).toEqual([
      { code: "schema", at: "/group", message: "must be at least 1 character" },
    ]);
  });

  it.each([
    ["", ["must NOT have fewer than 3 characters"]],
    [
      "A",
      [
        "must NOT have fewer than 3 characters",
        'must match pattern "^[a-z]+$"',
      ],
    ],
  ])("in an app's own schema: %j", (code, messages) => {
    const result = checkManifest({
      koopla: "0.1",
      app: "forms",
      version: "1.0.0",
      transport: { kind: "websocket" },
      actions: {
        submit: {
          input: {
            type: "object",
            properties: {
              code: { type: "string", minLength: 3, pattern: "^[a-z]+$" },
            },
          },
          output: true,
        },
      },
    });
    if (!result.ok) {
      throw new Error("want a valid manifest");
    }

    expect(result.manifest.check(actionInput("submit"), { code })).toEqual(
      messages.map((message) => ({ code: "schema", at: "/code", message })),
    );
  });
});
