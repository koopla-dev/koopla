/**
 * Runs an implementation against the shared fixtures in spec/fixtures
 * (ADR-0004 §4). It is test support: only test code imports it.
 *
 * ```ts
 * it.each(conformanceCases(subject))("$name", ({ check }) => check());
 * ```
 *
 * @module
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  sign,
  verify,
  VerifyCode,
  type SignInput,
  type VerifyResult,
} from "./callsig.js";
import { isObject, resolve } from "./jsonpointer.js";
import { Code, type Problem } from "./problems.js";
import { checkCall, checkEvent, checkManifest, checkRule } from "./validate.js";

export type Awaitable<T> = T | PromiseLike<T>;

/** Classifies a manifest change by README §6. */
export type Verdict = "safe" | "breaking";

/** A signed call as an app receives it, with the app's clock (README §7). */
export interface SignedRequest {
  /** The hub's public keys, `whpk_…`. */
  readonly publicKeys: readonly string[];
  /** The receiving app's id. */
  readonly endpoint: string;
  /** The request's headers, by name in the case the fixture writes it. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The app's clock, in seconds since the Unix epoch. */
  readonly now: number;
}

/**
 * The code under test. Leave a member out for a kind the package does not
 * handle. The checks return the problems they find: none to accept their
 * input.
 */
export interface Subject {
  /** Checks a parsed manifest. */
  readonly manifest?: (doc: unknown) => Awaitable<readonly Problem[]>;
  /** Checks one parsed JSON-RPC message of an action call. */
  readonly call?: (doc: unknown) => Awaitable<readonly Problem[]>;
  /**
   * Checks value against the schema at a JSON Pointer into the manifest: an
   * action's input or output, or an event's payload.
   */
  readonly payload?: (
    manifest: unknown,
    schema: string,
    value: unknown,
  ) => Awaitable<readonly Problem[]>;
  /** Classifies the change from one manifest version to the next. */
  readonly compare?: (before: unknown, after: unknown) => Awaitable<Verdict>;
  /** Checks the parsed message an app sends to publish an event. */
  readonly event?: (doc: unknown) => Awaitable<readonly Problem[]>;
  /**
   * Checks a parsed rule. With it, the mapping cases run too, but only to
   * check that each is well formed: checking a map against manifests is the
   * hub's, in Go (ADR-0010 §10).
   */
  readonly rule?: (doc: unknown) => Awaitable<readonly Problem[]>;
  /** Signs a call to an app and returns its `webhook-signature`. */
  readonly sign?: (input: SignInput & { body: string }) => Awaitable<string>;
  /** Verifies a signed call. */
  readonly verify?: (request: SignedRequest) => Awaitable<VerifyResult>;
}

/** One fixture, named after its path under spec/fixtures. */
export interface ConformanceCase {
  readonly name: string;
  readonly check: () => Promise<void>;
}

/** Thrown when a subject fails a fixture, or a fixture breaks ADR-0004. */
export class ConformanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConformanceError";
  }
}

/**
 * The subject backed by `@koopla/spec/validate`. A package uses its members as
 * stand-ins for the kinds it has no code of its own for yet (ADR-0004 §5),
 * each marked with the issue that replaces it.
 */
export const checker = {
  manifest: (doc: unknown): readonly Problem[] => {
    const result = checkManifest(doc);
    return result.ok ? [] : result.problems;
  },
  call: (doc: unknown): readonly Problem[] => checkCall(doc),
  event: (doc: unknown): readonly Problem[] => checkEvent(doc),
  rule: (doc: unknown): readonly Problem[] => checkRule(doc),
  payload: (
    manifest: unknown,
    schema: string,
    value: unknown,
  ): readonly Problem[] => {
    const result = checkManifest(manifest);
    if (!result.ok) {
      throw new ConformanceError(
        `the payload's manifest is invalid:\n${describe(result.problems)}`,
      );
    }
    return result.manifest.check(schema, value);
  },
} as const satisfies Subject;

/**
 * The subject backed by `@koopla/spec/callsig`, for packages that sign or
 * verify calls with it.
 */
export const callSig = {
  sign: async (input: SignInput): Promise<string> =>
    (await sign(input))["webhook-signature"],
  verify: (request: SignedRequest): Promise<VerifyResult> => verify(request),
} as const satisfies Subject;

/**
 * Returns one case per fixture of the kinds the subject handles. Compat cases
 * run when the subject has manifest or compare: manifest checks that both
 * sides are valid, and compare that the verdict matches the folder. Payload
 * cases also check their manifest with manifest, when the subject has it.
 * Mapping cases run when the subject has rule, to check that each is well
 * formed. Valid signature cases run when the subject has sign or verify, and
 * invalid ones when it has verify.
 *
 * @throws {ConformanceError} if the subject handles no kind, or the fixture
 *   tree breaks the layout of ADR-0004 §3.
 */
export function conformanceCases(subject: Subject): readonly ConformanceCase[] {
  const { manifest, call, payload, compare, event, rule } = subject;
  if (
    !manifest &&
    !call &&
    !payload &&
    !compare &&
    !event &&
    !rule &&
    !subject.sign &&
    !subject.verify
  ) {
    throw new ConformanceError("the subject handles no kind of fixture");
  }
  const files = listFixtures();
  const cases: ConformanceCase[] = [];
  const add = (
    folder: string,
    check: (raw: unknown) => Promise<void>,
  ): void => {
    for (const name of files.get(folder) ?? []) {
      cases.push({ name, check: () => check(readFixture(name)) });
    }
  };

  if (manifest) {
    add("manifests/valid", async (doc) => {
      accepts(await manifest(doc));
    });
    add("manifests/invalid", (raw) =>
      invalidDocument(raw, manifest, [
        Code.Schema,
        Code.UnresolvedRef,
        Code.InputNotObject,
        Code.PatternNotPortable,
      ]),
    );
  }
  if (call) {
    add("calls/valid", async (doc) => {
      accepts(await call(doc));
    });
    add("calls/invalid", (raw) => invalidDocument(raw, call, [Code.Schema]));
  }
  if (payload) {
    add("payloads/valid", async (raw) => {
      const c = fields(raw, "description", "manifest", "schema", "value");
      const target = await payloadTarget(c, manifest);
      accepts(await payload(target.manifest, target.schema, c["value"]));
    });
    add("payloads/invalid", async (raw) => {
      const c = fields(
        raw,
        "description",
        "manifest",
        "schema",
        "value",
        "error",
      );
      const want = expectedError(c["error"], c["value"], [Code.Schema]);
      const target = await payloadTarget(c, manifest);
      refuses(await payload(target.manifest, target.schema, c["value"]), want);
    });
  }
  if (manifest || compare) {
    for (const label of ["breaking", "safe"] as const) {
      add(`compat/${label}`, async (raw) => {
        const c = fields(raw, "description", "before", "after");
        checkBump(label, c["before"], c["after"]);
        if (manifest) {
          for (const side of ["before", "after"] as const) {
            const problems = await manifest(c[side]);
            if (problems.length > 0) {
              fail(`the subject refuses "${side}":\n${describe(problems)}`);
            }
          }
        }
        if (compare) {
          const got = await compare(c["before"], c["after"]);
          if (got !== label) {
            fail(`compare returns "${got}", want "${label}"`);
          }
        }
      });
    }
  }
  if (event) {
    add("events/valid", async (doc) => {
      accepts(await event(doc));
    });
    add("events/invalid", (raw) => invalidDocument(raw, event, [Code.Schema]));
  }
  if (rule) {
    add("rules/valid", async (doc) => {
      accepts(await rule(doc));
    });
    add("rules/invalid", (raw) => invalidDocument(raw, rule, [Code.Schema]));
    add("mappings/valid", (raw) =>
      wellFormedMapping(
        fields(raw, "description", "manifests", "rule"),
        rule,
        manifest,
      ),
    );
    add("mappings/invalid", async (raw) => {
      const c = fields(raw, "description", "manifests", "rule", "error");
      expectedError(c["error"], c["rule"], mappingCodes);
      await wellFormedMapping(c, rule, manifest);
    });
  }
  if (subject.sign || subject.verify) {
    add("signatures/valid", (raw) => validSignature(raw, subject));
  }
  const verifier = subject.verify;
  if (verifier) {
    add("signatures/invalid", (raw) => invalidSignature(raw, verifier));
  }
  return cases;
}

// The fixture tree: every folder and the folders inside it (ADR-0004 §3).
const layout: ReadonlyMap<string, readonly string[]> = new Map([
  ["calls", ["valid", "invalid"]],
  ["compat", ["breaking", "safe"]],
  ["manifests", ["valid", "invalid"]],
  ["payloads", ["valid", "invalid"]],
  // Event messages, rules, and rules checked against manifests (README §4,
  // §9, ADR-0010 §10).
  ["events", ["valid", "invalid"]],
  ["rules", ["valid", "invalid"]],
  ["mappings", ["valid", "invalid"]],
  // Signed calls (README §7, ADR-0009 §8).
  ["signatures", ["valid", "invalid"]],
]);

const fixturesDir = join(
  dirname(createRequire(import.meta.url).resolve("@koopla/spec/package.json")),
  "fixtures",
);

/**
 * Returns the *.json files of every folder in the layout, by folder, as paths
 * under the fixture root. Throws on every way the tree breaks the layout.
 */
function listFixtures(): Map<string, string[]> {
  const errors: string[] = [];
  const files = new Map<string, string[]>();
  const isDir = (path: string): boolean => statSync(path).isDirectory();
  const list = (dir: string): string[] => {
    try {
      return readdirSync(join(fixturesDir, dir)).sort();
    } catch {
      errors.push(`${dir}: missing`);
      return [];
    }
  };

  for (const name of list(".")) {
    const known = layout.has(name) && isDir(join(fixturesDir, name));
    if (!known && name !== "README.md") {
      errors.push(`${name}: not part of the fixture layout`);
    }
  }
  for (const [kind, subs] of layout) {
    for (const name of list(kind)) {
      if (!subs.includes(name) || !isDir(join(fixturesDir, kind, name))) {
        errors.push(`${kind}/${name}: not part of the fixture layout`);
      }
    }
    for (const sub of subs) {
      const dir = `${kind}/${sub}`;
      const found: string[] = [];
      for (const name of list(dir)) {
        const path = `${dir}/${name}`;
        if (!name.endsWith(".json") || isDir(join(fixturesDir, path))) {
          errors.push(`${path}: only *.json files belong here`);
        } else {
          found.push(path);
        }
      }
      if (found.length === 0) {
        errors.push(`${dir}: has no fixtures`);
      }
      files.set(dir, found);
    }
  }

  if (errors.length > 0) {
    throw new ConformanceError(
      `spec/fixtures breaks the layout of ADR-0004 §3:\n${errors.join("\n")}`,
    );
  }
  return files;
}

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(join(fixturesDir, name), "utf8"));
}

type Case = Record<string, unknown>;

/** Checks that a case file has exactly the given members. */
function fields(raw: unknown, ...want: string[]): Case {
  if (!isObject(raw)) {
    fixture("a case file is a JSON object");
  }
  for (const name of Object.keys(raw)) {
    if (!want.includes(name)) {
      fixture(`unknown field "${name}": a case has ${want.join(", ")}`);
    }
  }
  for (const name of want) {
    if (!(name in raw)) {
      fixture(`missing field "${name}"`);
    }
  }
  if (typeof raw["description"] !== "string" || raw["description"] === "") {
    fixture(`"description" must be a non-empty string`);
  }
  return raw;
}

interface Expected {
  readonly code: string;
  readonly at: string;
}

/**
 * Reads a case's error member and checks that its code is one of codes and
 * its pointer names something in the document.
 */
function expectedError(
  raw: unknown,
  document: unknown,
  codes: readonly Code[],
): Expected {
  if (
    !isObject(raw) ||
    Object.keys(raw).length !== 2 ||
    typeof raw["code"] !== "string" ||
    typeof raw["at"] !== "string"
  ) {
    fixture(`"error" has exactly "code" and "at", both strings`);
  }
  const want = { code: raw["code"], at: raw["at"] };
  if (!(codes as readonly string[]).includes(want.code)) {
    fixture(`error code "${want.code}" is not one of ${codes.join(", ")} here`);
  }
  if (!resolve(document, want.at).found) {
    fixture(`error.at "${want.at}" names nothing in the document`);
  }
  return want;
}

async function invalidDocument(
  raw: unknown,
  check: (doc: unknown) => Awaitable<readonly Problem[]>,
  codes: readonly Code[],
): Promise<void> {
  const c = fields(raw, "description", "error", "document");
  const want = expectedError(c["error"], c["document"], codes);
  refuses(await check(c["document"]), want);
}

// The codes of a rule checked against its apps' manifests (README §9).
const mappingCodes: readonly Code[] = [
  Code.AppNotFound,
  Code.EventNotFound,
  Code.ActionNotFound,
  Code.MappingSyntax,
  Code.FieldNotFound,
  Code.FieldRequired,
  Code.SourceNotFound,
  Code.TypeMismatch,
  Code.ValueMissing,
  Code.MappingError,
];

/**
 * Checks that a mapping case is well formed: its rule passes the subject's
 * rule check, and it names manifest fixtures that the subject's manifest
 * check, when it has one, accepts.
 */
async function wellFormedMapping(
  c: Case,
  rule: NonNullable<Subject["rule"]>,
  manifest: Subject["manifest"],
): Promise<void> {
  const problems = await rule(c["rule"]);
  if (problems.length > 0) {
    fixture(`the case's rule is invalid:
${describe(problems)}`);
  }
  const names = c["manifests"];
  if (
    !Array.isArray(names) ||
    names.length === 0 ||
    !names.every(
      (n): n is string =>
        typeof n === "string" && n.startsWith("manifests/valid/"),
    )
  ) {
    fixture(
      `"manifests" must list paths of fixtures in manifests/valid/, got ${JSON.stringify(names)}`,
    );
  }
  for (const name of names) {
    const doc = readFixture(name);
    if (manifest) {
      const refused = await manifest(doc);
      if (refused.length > 0) {
        fail(
          `the subject refuses the case's manifest ${name}:
${describe(refused)}`,
        );
      }
    }
  }
}

const payloadSchema =
  /^\/(actions\/[^/]+\/(input|output)|events\/[^/]+\/payload)$/;

/**
 * Reads the manifest fixture a payload case names and checks that its schema
 * pointer names an input, output or payload in it.
 */
async function payloadTarget(
  c: Case,
  manifest: Subject["manifest"],
): Promise<{ manifest: unknown; schema: string }> {
  const name = c["manifest"];
  const schema = c["schema"];
  if (typeof name !== "string" || !name.startsWith("manifests/valid/")) {
    fixture(`"manifest" must be the path of a fixture in manifests/valid/`);
  }
  if (typeof schema !== "string" || !payloadSchema.test(schema)) {
    fixture(
      `"schema" must point at an action's input or output or an event's payload`,
    );
  }
  const doc = readFixture(name);
  if (!resolve(doc, schema).found) {
    fixture(`${name} has no schema at ${schema}`);
  }
  if (manifest) {
    const problems = await manifest(doc);
    if (problems.length > 0) {
      fail(
        `the subject refuses the case's manifest ${name}:\n${describe(problems)}`,
      );
    }
  }
  return { manifest: doc, schema };
}

/**
 * Checks that a pair is also an example of §6 versioning: a breaking change
 * bumps the major version and a safe one the minor version.
 */
function checkBump(label: Verdict, before: unknown, after: unknown): void {
  const [beforeMajor, beforeMinor] = majorMinor(before);
  const [afterMajor, afterMinor] = majorMinor(after);
  if (label === "breaking" && afterMajor <= beforeMajor) {
    fixture(
      `a breaking change bumps the major version, got ${String(beforeMajor)} → ${String(afterMajor)}`,
    );
  }
  if (
    label === "safe" &&
    (afterMajor !== beforeMajor || afterMinor <= beforeMinor)
  ) {
    fixture(
      `a safe change bumps the minor version, got ${String(beforeMajor)}.${String(beforeMinor)} → ${String(afterMajor)}.${String(afterMinor)}`,
    );
  }
}

function majorMinor(manifest: unknown): [number, number] {
  const version = isObject(manifest) ? manifest["version"] : undefined;
  const match =
    typeof version === "string" ? /^(\d+)\.(\d+)\.\d+/.exec(version) : null;
  if (!match) {
    fixture(`version ${JSON.stringify(version)} is not MAJOR.MINOR.PATCH`);
  }
  return [Number(match[1]), Number(match[2])];
}

/** Reads a signature case, with the members every case has and more. */
function signedRequest(
  raw: unknown,
  ...more: string[]
): { c: Case; request: SignedRequest } {
  const c = fields(
    raw,
    "description",
    "publicKeys",
    "endpoint",
    "now",
    "headers",
    "body",
    ...more,
  );
  const { publicKeys, endpoint, now, headers, body } = c;
  if (
    !Array.isArray(publicKeys) ||
    publicKeys.length === 0 ||
    !publicKeys.every((k) => typeof k === "string") ||
    typeof endpoint !== "string" ||
    endpoint === "" ||
    typeof now !== "number" ||
    !Number.isSafeInteger(now) ||
    !isObject(headers) ||
    !Object.values(headers).every((v) => typeof v === "string") ||
    typeof body !== "string"
  ) {
    fixture(
      `"publicKeys" is a list of strings, "endpoint" a string, "now" an integer, "headers" an object of strings and "body" a string`,
    );
  }
  return {
    c,
    request: {
      publicKeys,
      endpoint,
      now,
      headers: headers as Record<string, string>,
      body,
    },
  };
}

function headerOf(request: SignedRequest, name: string): string {
  const found = Object.entries(request.headers).find(
    ([key]) => key.toLowerCase() === name,
  );
  return found?.[1] ?? "";
}

async function validSignature(raw: unknown, subject: Subject): Promise<void> {
  const { c, request } = signedRequest(raw, "secretKey");
  if (subject.verify) {
    const result = await subject.verify(request);
    if (!result.ok) {
      fail(
        `the subject refuses a valid fixture: ${result.code}: ${result.message}`,
      );
    }
  }
  if (subject.sign) {
    const secretKey = c["secretKey"];
    if (typeof secretKey !== "string") {
      fixture(`"secretKey" must be a string`);
    }
    const got = await subject.sign({
      secretKey,
      endpoint: request.endpoint,
      id: headerOf(request, "webhook-id"),
      timestamp: Number(headerOf(request, "webhook-timestamp")),
      body: request.body,
    });
    const sent = headerOf(request, "webhook-signature").split(" ");
    if (!sent.includes(got)) {
      fail(
        `sign returns "${got}", which is not one of the fixture's signatures ${JSON.stringify(sent)}`,
      );
    }
  }
}

const verifyCodes: readonly string[] = Object.values(VerifyCode);

async function invalidSignature(
  raw: unknown,
  check: NonNullable<Subject["verify"]>,
): Promise<void> {
  const { c, request } = signedRequest(raw, "error");
  const error = c["error"];
  if (
    !isObject(error) ||
    Object.keys(error).length !== 1 ||
    typeof error["code"] !== "string" ||
    !verifyCodes.includes(error["code"])
  ) {
    fixture(`"error" has exactly "code", one of ${verifyCodes.join(", ")}`);
  }
  const want = error["code"];
  const result = await check(request);
  if (result.ok) {
    fail(`the subject accepts an invalid fixture; want ${want}`);
  }
  if (result.code !== want) {
    fail(
      `the subject refuses with ${result.code}, want ${want}: ${result.message}`,
    );
  }
}

function accepts(problems: readonly Problem[]): void {
  if (problems.length > 0) {
    fail(`the subject refuses a valid fixture:\n${describe(problems)}`);
  }
}

/**
 * Fails unless the subject refused its input with a problem that has the
 * expected code and location. Other problems may come with it.
 */
function refuses(problems: readonly Problem[], want: Expected): void {
  if (problems.length === 0) {
    fail(
      `the subject accepts an invalid fixture; want ${want.code} at "${want.at}"`,
    );
  }
  if (!problems.some((p) => p.code === want.code && p.at === want.at)) {
    fail(
      `no problem is ${want.code} at "${want.at}"; the subject reports:\n${describe(problems)}`,
    );
  }
}

function describe(problems: readonly Problem[]): string {
  return problems
    .map((p) => `  ${p.code} at "${p.at}": ${p.message}`)
    .join("\n");
}

function fail(message: string): never {
  throw new ConformanceError(message);
}

function fixture(message: string): never {
  throw new ConformanceError(`fixture: ${message}`);
}
