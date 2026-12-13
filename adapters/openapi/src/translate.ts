/**
 * The OpenAPI document and the config → the manifest, a route for each
 * action and the patterns dropped on the way (ADR-0037 §5). Pure and
 * deterministic: the same document and config give the same result, and every
 * error is reported at once.
 *
 * @module
 */
import { checkManifest, type Problem } from "@koopla/spec/validate";
import type { ActionConfig, Config } from "./config.js";
import { isObject, resolveLocal } from "./document.js";
import { AdapterError, type AdapterErrorCode } from "./errors.js";
import { SchemaConverter, token, type Site } from "./schema.js";

/** How a call reaches one upstream operation. */
export interface Route {
  /** `POST /invoices`, as logs and errors name it. */
  readonly operation: string;
  readonly method: string;
  /** The path template, as the document writes it. */
  readonly path: string;
  readonly parameters: readonly RouteParameter[];
  /** Whether the input's `body` is sent as the JSON request body. */
  readonly body: boolean;
  readonly idempotent: boolean;
  readonly timeoutMs: number | undefined;
}

export interface RouteParameter {
  readonly name: string;
  readonly in: "path" | "query";
  /** Whether the value is a list. */
  readonly array: boolean;
}

/** A pattern the manifest can't hold, which was left out (ADR-0025 §3.3). */
export interface Dropped {
  /** Where it was in the manifest. */
  readonly at: string;
  readonly pattern: string;
  /** The checker's message. */
  readonly message: string;
  readonly action: string | undefined;
}

export type Manifest = Record<string, unknown>;

export type Translation =
  | {
      readonly ok: true;
      readonly manifest: Manifest;
      readonly routes: ReadonlyMap<string, Route>;
      readonly dropped: readonly Dropped[];
      /** The upstream's base URL, as the config or the document gives it. */
      readonly server: string;
    }
  | { readonly ok: false; readonly errors: readonly AdapterError[] };

const methods = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
] as const;

/** One operation of the document. */
interface Operation {
  readonly method: string;
  readonly path: string;
  readonly id: string | undefined;
  readonly node: Record<string, unknown>;
  readonly item: Record<string, unknown>;
}

/**
 * Translates the operations the config lists.
 *
 * @param version The manifest's `version`: the file's, or `0.1.0` for a new one.
 * @param documentURL Where the document was read from, when it was a URL.
 */
export function translate(
  document: unknown,
  config: Config,
  version: string,
  documentURL?: URL,
): Translation {
  if (!isObject(document)) {
    return failed(
      "openapi_unsupported",
      "the document is not an OpenAPI document",
    );
  }
  const oas = document["openapi"];
  if (typeof oas !== "string" || !/^3\.[01]\.\d+/.test(oas)) {
    return failed(
      "openapi_unsupported",
      typeof document["swagger"] === "string"
        ? `the document is Swagger ${document["swagger"]}: convert it to OpenAPI 3 first`
        : `the document's openapi is ${JSON.stringify(oas)}: only 3.0.x and 3.1.x are read`,
    );
  }
  const oas31 = oas.startsWith("3.1");
  const dialect = document["jsonSchemaDialect"];
  if (
    oas31 &&
    dialect !== undefined &&
    dialect !== "https://json-schema.org/draft/2020-12/schema"
  ) {
    return failed(
      "dialect_unsupported",
      `the document's jsonSchemaDialect is ${JSON.stringify(dialect)}: only JSON Schema 2020-12 is read`,
    );
  }

  const operations = indexOperations(document);
  const names = Object.keys(config.actions);
  if (names.length === 0) {
    return failed("actions_missing", suggest(operations));
  }
  const server = serverOf(document, config, documentURL);
  const build = new Build(document, new SchemaConverter(document, oas31));
  if (server === undefined) {
    build.errors.push(
      new AdapterError(
        "server_missing",
        'the config has no "server" and the document has no server to start from: set "server" in koopla-openapi.json',
      ),
    );
  }
  for (const name of names.sort()) {
    const action = config.actions[name];
    if (action !== undefined) {
      build.action(name, action, operations);
    }
  }
  const schemas = build.converter.schemas();
  const errors = [...build.errors, ...build.converter.errors];
  if (errors.length > 0 || server === undefined) {
    return { ok: false, errors };
  }

  const manifest: Manifest = {
    koopla: "0.1",
    app: config.app,
    version,
    ...(config.group === undefined ? {} : { group: config.group }),
    transport: { kind: "websocket" },
    actions: Object.fromEntries(build.actions),
    ...(Object.keys(schemas).length === 0
      ? {}
      : { schemas: sortKeys(schemas) }),
  };
  const checked = checkAndRelax(manifest);
  if (!checked.ok) {
    return { ok: false, errors: checked.errors };
  }
  return {
    ok: true,
    manifest,
    routes: build.routes,
    dropped: checked.dropped,
    server,
  };
}

function failed(code: AdapterErrorCode, message: string): Translation {
  return { ok: false, errors: [new AdapterError(code, message)] };
}

/** The operations of the document, in path and method order. */
function indexOperations(document: Record<string, unknown>): Operation[] {
  const paths = isObject(document["paths"]) ? document["paths"] : {};
  const found: Operation[] = [];
  for (const path of Object.keys(paths).sort()) {
    const item = paths[path];
    if (!isObject(item)) continue;
    for (const method of methods) {
      const node = item[method];
      if (!isObject(node)) continue;
      const id = node["operationId"];
      found.push({
        method: method.toUpperCase(),
        path,
        id: typeof id === "string" ? id : undefined,
        node,
        item,
      });
    }
  }
  return found;
}

/** The names a person could give each operation: ADR-0025 §3.1's rule. */
function suggest(operations: readonly Operation[]): string {
  const lines = operations.map((op) => {
    const name = actionName(op.id ?? `${op.method} ${op.path}`);
    return `  ${(name ?? "(write a name)").padEnd(32)}${op.method} ${op.path}`;
  });
  return [
    'koopla-openapi.json lists no actions. Add the ones to expose under "actions", for example:',
    ...(lines.length === 0 ? ["  (the document has no operations)"] : lines),
  ].join("\n");
}

/** Writes a name in snake_case (ADR-0025 §3.1), or undefined when it isn't one. */
function actionName(text: string): string | undefined {
  const name = text
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  return /^[a-z]/.test(name) && name.length <= 64 ? name : undefined;
}

/** The config's server, or the document's first, resolved against its URL. */
function serverOf(
  document: Record<string, unknown>,
  config: Config,
  documentURL: URL | undefined,
): string | undefined {
  if (config.server !== undefined) {
    return config.server.replace(/\/+$/, "");
  }
  const servers = document["servers"];
  const first = Array.isArray(servers) ? (servers[0] as unknown) : undefined;
  let url = "/";
  if (isObject(first) && typeof first["url"] === "string") {
    const variables = isObject(first["variables"]) ? first["variables"] : {};
    url = first["url"].replaceAll(/\{([^}]+)\}/g, (whole, name: string) => {
      const variable = variables[name];
      return isObject(variable) && typeof variable["default"] === "string"
        ? variable["default"]
        : whole;
    });
  }
  try {
    const resolved =
      documentURL === undefined
        ? /^https?:\/\//i.test(url)
          ? new URL(url)
          : undefined
        : new URL(url, documentURL);
    return resolved?.href.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/** Translates the actions one by one, and collects what they produce. */
class Build {
  readonly errors: AdapterError[] = [];
  readonly actions = new Map<string, Record<string, unknown>>();
  readonly routes = new Map<string, Route>();

  constructor(
    private readonly document: Record<string, unknown>,
    readonly converter: SchemaConverter,
  ) {}

  action(
    name: string,
    config: ActionConfig,
    operations: readonly Operation[],
  ): void {
    const op = find(operations, config.operation);
    if (op === undefined) {
      this.errors.push(
        new AdapterError(
          "operation_not_found",
          `${config.operation} is not in the document`,
          { action: name },
        ),
      );
      return;
    }
    const before = this.errors.length + this.converter.errors.length;
    const at = `/paths/${token(op.path)}/${op.method.toLowerCase()}`;
    const here = (extra: string): Site => ({
      action: name,
      at: `${at}${extra}`,
    });
    const fail = (
      code: AdapterErrorCode,
      extra: string,
      message: string,
    ): void => {
      this.errors.push(
        new AdapterError(code, `${config.operation}: ${message}`, {
          action: name,
          at: `${at}${extra}`,
        }),
      );
    };

    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    const parameters: RouteParameter[] = [];
    const taken = new Set<string>(["body"]);
    for (const { parameter, where } of this.parameters(op, fail)) {
      const where2 = `/parameters/${where}`;
      const place = parameter["in"];
      const pname = parameter["name"];
      if (typeof pname !== "string") continue;
      if (place !== "path" && place !== "query") {
        if (parameter["required"] === true) {
          fail(
            "parameter_unsupported",
            where2,
            `the ${String(place)} parameter "${pname}" is required, and only path and query parameters are read`,
          );
        }
        continue; // an optional header or cookie parameter is left out
      }
      if (taken.has(pname)) {
        fail(
          "name_collision",
          where2,
          pname === "body"
            ? `a parameter is named "body", which the input uses for the request body`
            : `two parameters are named "${pname}"`,
        );
        continue;
      }
      taken.add(pname);
      const array = this.checkParameter(parameter, pname, place, where2, fail);
      if (array === undefined) continue;
      properties[pname] = this.converter.convert(
        parameter["schema"] ?? {},
        here(`${where2}/schema`),
      );
      if (place === "path" || parameter["required"] === true) {
        required.push(pname);
      }
      parameters.push({ name: pname, in: place, array });
    }

    const body = this.requestBody(op, fail, here);
    if (body !== undefined) {
      properties["body"] = body.schema;
      if (body.required) required.push("body");
    }

    const output = this.output(op, fail, here);
    if (this.errors.length + this.converter.errors.length > before) {
      return;
    }
    const idempotent =
      config.idempotent ?? (op.method === "GET" || op.method === "HEAD");
    const description = [
      config.description,
      op.node["summary"],
      op.node["description"],
    ].find((d): d is string => typeof d === "string" && d.trim() !== "");
    this.actions.set(name, {
      ...(description === undefined ? {} : { description }),
      input: sortKeys({
        type: "object",
        properties,
        ...(required.length === 0 ? {} : { required: required.sort() }),
        additionalProperties: false,
      }),
      output: sortKeys(output),
      ...(idempotent ? { idempotent: true } : {}),
      ...(config.timeoutMs === undefined
        ? {}
        : { timeoutMs: config.timeoutMs }),
    });
    this.routes.set(name, {
      operation: `${op.method} ${op.path}`,
      method: op.method,
      path: op.path,
      parameters,
      body: body !== undefined,
      idempotent,
      timeoutMs: config.timeoutMs,
    });
  }

  /** The operation's parameters, with the path's own overridden by its own. */
  private *parameters(
    op: Operation,
    fail: Failer,
  ): Generator<{ parameter: Record<string, unknown>; where: string }> {
    const seen = new Set<string>();
    const lists: [unknown, string][] = [
      [op.node["parameters"], ""],
      [op.item["parameters"], "path-level/"],
    ];
    for (const [list, prefix] of lists) {
      if (!Array.isArray(list)) continue;
      for (const [i, raw] of list.entries()) {
        const parameter = this.deref(raw);
        if (parameter === undefined) {
          fail(
            "ref_unsupported",
            `/parameters/${String(i)}`,
            "a parameter refers to something outside this document's #/components",
          );
          continue;
        }
        const key = `${String(parameter["in"])} ${String(parameter["name"])}`;
        if (seen.has(key)) continue;
        seen.add(key);
        yield { parameter, where: `${prefix}${String(i)}` };
      }
    }
  }

  /** Follows a local `$ref` of a parameter, request body or response. */
  private deref(node: unknown): Record<string, unknown> | undefined {
    let current = node;
    for (let hops = 0; isObject(current) && "$ref" in current; hops++) {
      const ref = current["$ref"];
      if (typeof ref !== "string" || hops > 16) return undefined;
      current = resolveLocal(this.document, ref);
    }
    return isObject(current) ? current : undefined;
  }

  /** Whether the parameter is a list, or undefined when it can't be read. */
  private checkParameter(
    parameter: Record<string, unknown>,
    name: string,
    place: "path" | "query",
    where: string,
    fail: Failer,
  ): boolean | undefined {
    const unsupported = (why: string): void => {
      fail("parameter_unsupported", where, `the parameter "${name}" ${why}`);
    };
    if ("content" in parameter) {
      unsupported("has content, not a schema");
      return;
    }
    const style = parameter["style"];
    if (
      style !== undefined &&
      style !== (place === "path" ? "simple" : "form")
    ) {
      unsupported(
        `has the style ${JSON.stringify(style)}: only ${place === "path" ? "simple" : "form"} is read`,
      );
      return;
    }
    const kind = this.kind(parameter["schema"]);
    if (kind === "other") {
      unsupported("is not a primitive or a list of primitives");
      return;
    }
    if (
      kind === "array" &&
      place === "query" &&
      parameter["explode"] === false
    ) {
      unsupported(
        "is a list with explode: false, and only explode: true is read",
      );
      return;
    }
    return kind === "array";
  }

  private kind(schema: unknown): "primitive" | "array" | "other" {
    const resolved = this.converter.resolve(schema ?? {});
    if (typeof resolved === "boolean") return "primitive";
    if (!isObject(resolved)) return "other";
    const types = ([] as unknown[]).concat(resolved["type"] ?? []);
    if (types.includes("array")) {
      return this.kind(resolved["items"]) === "primitive" ? "array" : "other";
    }
    if (types.includes("object")) return "other";
    const compound = ["properties", "allOf", "anyOf", "oneOf", "items"].some(
      (k) => k in resolved,
    );
    return compound && types.length === 0 ? "other" : "primitive";
  }

  private requestBody(
    op: Operation,
    fail: Failer,
    here: (extra: string) => Site,
  ): { schema: unknown; required: boolean } | undefined {
    if (op.node["requestBody"] === undefined) return undefined;
    const body = this.deref(op.node["requestBody"]);
    if (body === undefined) {
      fail(
        "ref_unsupported",
        "/requestBody",
        "the request body refers to something outside this document's #/components",
      );
      return undefined;
    }
    const media = jsonMedia(body["content"]);
    if (media === undefined) {
      fail(
        "content_unsupported",
        "/requestBody/content",
        `the request body is ${mediaTypes(body["content"])}, and only JSON is read`,
      );
      return undefined;
    }
    return {
      schema: this.converter.convert(
        media["schema"] ?? {},
        here("/requestBody/content/schema"),
      ),
      required: body["required"] === true,
    };
  }

  private output(
    op: Operation,
    fail: Failer,
    here: (extra: string) => Site,
  ): unknown {
    const responses = isObject(op.node["responses"])
      ? op.node["responses"]
      : {};
    const schemas = new Map<string, unknown>();
    for (const status of Object.keys(responses).sort()) {
      if (!/^2(\d\d|XX)$/i.test(status)) continue;
      const response = this.deref(responses[status]);
      if (response === undefined) {
        fail(
          "ref_unsupported",
          `/responses/${status}`,
          `the ${status} response refers to something outside this document's #/components`,
        );
        continue;
      }
      const content = response["content"];
      let schema: unknown = { type: "null" };
      if (isObject(content) && Object.keys(content).length > 0) {
        const media = jsonMedia(content);
        if (media === undefined) {
          fail(
            "content_unsupported",
            `/responses/${status}/content`,
            `the ${status} response is ${mediaTypes(content)}, and only JSON is read`,
          );
          continue;
        }
        schema = this.converter.convert(
          media["schema"] ?? {},
          here(`/responses/${status}/content/schema`),
        );
      }
      schemas.set(JSON.stringify(sortKeys(schema)), schema);
    }
    if (schemas.size === 0) {
      fail(
        "response_unsupported",
        "/responses",
        "it has no 2xx response to read",
      );
      return {};
    }
    const distinct = [...schemas.values()];
    return distinct.length === 1 ? distinct[0] : { anyOf: distinct };
  }
}

type Failer = (code: AdapterErrorCode, extra: string, message: string) => void;

function find(
  operations: readonly Operation[],
  name: string,
): Operation | undefined {
  const match = /^([A-Za-z]+) (\/.*)$/.exec(name);
  if (match === null) {
    return operations.find((op) => op.id === name);
  }
  const method = (match[1] ?? "").toUpperCase();
  return operations.find((op) => op.method === method && op.path === match[2]);
}

/** The media type object of a JSON body: `application/json`, or `+json`. */
function jsonMedia(content: unknown): Record<string, unknown> | undefined {
  if (!isObject(content)) return undefined;
  const keys = Object.keys(content);
  const key =
    keys.find((k) => k.toLowerCase() === "application/json") ??
    keys.find((k) => /^application\/[^;\s]+\+json\s*(;.*)?$/i.test(k)) ??
    keys.find((k) => /^application\/json\s*;/i.test(k));
  const media = key === undefined ? undefined : content[key];
  return isObject(media) ? media : undefined;
}

function mediaTypes(content: unknown): string {
  const keys = isObject(content) ? Object.keys(content) : [];
  return keys.length === 0 ? "of no media type" : keys.join(", ");
}

/** Copies a value with the members of every object in alphabetical order. */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (!isObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
}

type Relaxed =
  | { readonly ok: true; readonly dropped: Dropped[] }
  | { readonly ok: false; readonly errors: AdapterError[] };

/**
 * Checks the manifest with the spec's checker, and drops the patterns it
 * refuses as ADR-0025 §3.3 does: the upstream still checks its own. Any other
 * problem is a bug in the translation, or a pattern key that can't be dropped.
 */
function checkAndRelax(manifest: Manifest): Relaxed {
  const dropped: Dropped[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const checked = checkManifest(manifest);
    if (checked.ok) {
      return {
        ok: true,
        dropped: dropped.sort((a, b) => (a.at < b.at ? -1 : 1)),
      };
    }
    const rest: Problem[] = [];
    for (const problem of checked.problems) {
      const location = parentOf(manifest, problem.at);
      if (
        problem.code === "pattern_not_portable" &&
        location?.key === "pattern" &&
        typeof location.parent["pattern"] === "string"
      ) {
        dropped.push({
          at: problem.at,
          pattern: location.parent["pattern"],
          message: problem.message,
          action: actionAt(problem.at),
        });
        delete location.parent["pattern"];
      } else {
        rest.push(problem);
      }
    }
    if (rest.length > 0) {
      return {
        ok: false,
        errors: rest.map((p) => {
          const action = actionAt(p.at);
          return new AdapterError(
            p.code === "pattern_not_portable"
              ? "pattern_not_portable"
              : "manifest_invalid",
            p.code === "pattern_not_portable"
              ? `${p.at}: ${p.message}. Leaving the key out would change what the schema accepts, so the action can't be exposed.`
              : `koopla.json would break the spec at ${p.at}: ${p.message}. This is a bug in koopla-openapi: please report it.`,
            { ...(action === undefined ? {} : { action }), at: p.at },
          );
        }),
      };
    }
  }
  return {
    ok: false,
    errors: [
      new AdapterError(
        "manifest_invalid",
        "koopla.json can't be made to pass the spec's checker",
      ),
    ],
  };
}

function actionAt(at: string): string | undefined {
  const match = /^\/actions\/([^/]+)/.exec(at);
  return match?.[1];
}

/** The object a JSON Pointer's last token is a member of. */
function parentOf(
  document: unknown,
  at: string,
): { parent: Record<string, unknown>; key: string } | undefined {
  const tokens = at
    .split("/")
    .slice(1)
    .map((t) => t.replaceAll("~1", "/").replaceAll("~0", "~"));
  const key = tokens.pop();
  let node = document;
  for (const t of tokens) {
    if (!isObject(node) && !Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[t];
  }
  return key !== undefined && isObject(node)
    ? { parent: node, key }
    : undefined;
}
