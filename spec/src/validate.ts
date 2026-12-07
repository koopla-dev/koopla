/**
 * Checks Koopla documents against the spec: manifests, calls, event messages,
 * rules, the hub API's bodies, and values against a manifest's own schemas
 * (ADR-0004 §4).
 *
 * Every problem has a code and a JSON Pointer, normalised by the rules of
 * ADR-0004 §1 so that TypeScript and Go report the same locations.
 *
 * @module
 */
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import callSchema from "../call.schema.json" with { type: "json" };
import eventSchema from "../event.schema.json" with { type: "json" };
import hubApiSchema from "../hub-api.schema.json" with { type: "json" };
import manifestSchema from "../manifest.schema.json" with { type: "json" };
import ruleSchema from "../rule.schema.json" with { type: "json" };
import { manifestChecks, manifestSchemas } from "./checks.js";
import { pointer } from "./jsonpointer.js";
import { manifestMessages } from "./messages.js";
import {
  Code,
  schemaProblems,
  sortProblems,
  type Problem,
} from "./problems.js";

export { Code, type Problem } from "./problems.js";

/** The result of checking a manifest. */
export type ManifestCheck =
  | { readonly ok: true; readonly manifest: CheckedManifest }
  | { readonly ok: false; readonly problems: readonly Problem[] };

/** A manifest that passed every check, with its schemas compiled. */
export interface CheckedManifest {
  /**
   * Checks a value against one of the manifest's schemas, named by its JSON
   * Pointer: see {@link actionInput}, {@link actionOutput} and
   * {@link eventPayload}. The problems point into value.
   *
   * @throws {UnknownSchemaError} if the pointer names no such schema.
   */
  check(schema: string, value: unknown): readonly Problem[];
}

/** Thrown when a JSON Pointer names no input, output or payload. */
export class UnknownSchemaError extends Error {
  constructor(readonly schema: string) {
    super(`no such schema in the manifest: "${schema}"`);
    this.name = "UnknownSchemaError";
  }
}

/** The JSON Pointer of an action's input schema. */
export function actionInput(action: string): string {
  return pointer("actions", action, "input");
}

/** The JSON Pointer of an action's output schema. */
export function actionOutput(action: string): string {
  return pointer("actions", action, "output");
}

/** The JSON Pointer of an event's payload schema. */
export function eventPayload(event: string): string {
  return pointer("events", event, "payload");
}

/**
 * Checks a parsed manifest against manifest.schema.json and the three checks
 * of README §5, which run only on a manifest that passes the JSON Schema.
 */
export function checkManifest(doc: unknown): ManifestCheck {
  const schemas = specSchemas();
  const fail = (problems: Problem[]): ManifestCheck => ({
    ok: false,
    problems: sortProblems(problems),
  });

  if (!schemas.manifest(doc)) {
    return fail(schemaProblems(schemas.manifest.errors, manifestMessages));
  }
  const manifest = doc as Record<string, unknown>; // the schema requires an object
  const problems = manifestChecks(manifest);
  if (problems.length > 0) {
    return fail(problems);
  }
  return compileManifest(manifest);
}

/** Checks one parsed JSON-RPC message of an action call. */
export function checkCall(doc: unknown): readonly Problem[] {
  const { call } = specSchemas();
  return call(doc) ? [] : sortProblems(schemaProblems(call.errors));
}

/**
 * Checks the parsed message an app sends to publish an event against
 * event.schema.json (README §4). Whether the app declares the event, and
 * whether the payload matches it, is the job of the app's checked manifest.
 */
export function checkEvent(doc: unknown): readonly Problem[] {
  const { event } = specSchemas();
  return event(doc) ? [] : sortProblems(schemaProblems(event.errors));
}

/**
 * Checks a parsed rule against rule.schema.json (README §9). Its map is
 * checked against the apps' manifests by the hub.
 */
export function checkRule(doc: unknown): readonly Problem[] {
  const { rule } = specSchemas();
  return rule(doc) ? [] : sortProblems(schemaProblems(rule.errors));
}

/** Thrown when hub-api.schema.json has no definition by that name. */
export class UnknownDefinitionError extends Error {
  constructor(readonly definition: string) {
    super(`no such definition in hub-api.schema.json: "${definition}"`);
    this.name = "UnknownDefinitionError";
  }
}

/**
 * Checks a parsed body of the hub's API against the definition named def in
 * hub-api.schema.json, such as "AppList" or "Traffic" (README §8).
 *
 * @throws {UnknownDefinitionError} if there is no such definition.
 */
export function checkHubAPI(def: string, doc: unknown): readonly Problem[] {
  const { hubApi } = specSchemas();
  const validate = Object.hasOwn(hubApiSchema.$defs, def)
    ? hubApi.getSchema(`${hubApiSchema.$id}#/$defs/${def}`)
    : undefined;
  if (validate === undefined) throw new UnknownDefinitionError(def);
  return validate(doc) ? [] : sortProblems(schemaProblems(validate.errors));
}

// allowUnionTypes: event.schema.json's payload lists every JSON type in one
// "type" array. Without it, Ajv's strict mode logs a warning to the console
// of every program that checks a document, such as koopla init.
// verbose: each error carries its data, so schemaProblems can tell an empty
// value that breaks minLength from a short one.
const options = {
  validateFormats: false,
  allErrors: true,
  allowUnionTypes: true,
  verbose: true,
} as const;

interface SpecSchemas {
  readonly manifest: ValidateFunction;
  readonly call: ValidateFunction;
  readonly event: ValidateFunction;
  readonly rule: ValidateFunction;
  /** Holds hub-api.schema.json, whose definitions compile when first used. */
  readonly hubApi: Ajv2020;
}

let compiled: SpecSchemas | undefined;

function specSchemas(): SpecSchemas {
  if (compiled === undefined) {
    const ajv = new Ajv2020(options);
    ajv.addSchema(manifestSchema);
    ajv.addSchema(hubApiSchema);
    compiled = {
      manifest:
        ajv.getSchema(manifestSchema.$id) ?? unreachable(manifestSchema.$id),
      call: ajv.compile(callSchema),
      event: ajv.compile(eventSchema),
      rule: ajv.compile(ruleSchema),
      hubApi: ajv,
    };
  }
  return compiled;
}

function unreachable(id: string): never {
  throw new Error(`@koopla/spec: ${id} did not compile`);
}

// The URL a manifest's schemas are compiled under, so "#/schemas/Invoice"
// resolves against the manifest (ADR-0003 §3).
const manifestResource = "koopla:manifest";

/**
 * Compiles every input, output and payload against a resource built from the
 * manifest's schemas, actions and events. The whole manifest is never loaded
 * as a schema, because a top-level $schema would change its dialect
 * (ADR-0003 §3).
 *
 * Each manifest gets its own Ajv instance, so nothing outlives the manifest.
 * Strict mode is off: an app's schemas may use keywords Ajv doesn't know,
 * which JSON Schema allows and the Go validator accepts.
 */
function compileManifest(manifest: Record<string, unknown>): ManifestCheck {
  const resource: Record<string, unknown> = {};
  for (const member of ["schemas", "actions", "events"]) {
    if (member in manifest) {
      resource[member] = manifest[member];
    }
  }
  const ajv = new Ajv2020({ ...options, strict: false, validateSchema: false });
  ajv.addSchema(resource, manifestResource);

  const validators = new Map<string, ValidateFunction>();
  const problems: Problem[] = [];
  for (const { at } of manifestSchemas(manifest)) {
    if (at.startsWith("/schemas/")) {
      continue; // compiled when an action or event uses them
    }
    try {
      const validate = ajv.getSchema(`${manifestResource}#${at}`);
      if (validate === undefined) {
        throw new Error(`no schema at ${at}`);
      }
      validators.set(at, validate);
    } catch (err) {
      // The schema passed the meta-schema and the §5 checks but Ajv still
      // can't use it. Patterns never get here: check 3 refuses every pattern
      // outside the portable syntax, and RegExp compiles every one inside it.
      problems.push({ code: Code.Schema, at, message: String(err) });
    }
  }
  if (problems.length > 0) {
    return { ok: false, problems: sortProblems(problems) };
  }

  return {
    ok: true,
    manifest: {
      check(schema, value) {
        const validate = validators.get(schema);
        if (validate === undefined) {
          throw new UnknownSchemaError(schema);
        }
        return validate(value)
          ? []
          : sortProblems(schemaProblems(validate.errors));
      },
    },
  };
}
