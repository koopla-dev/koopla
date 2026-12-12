/**
 * koopla.json, the app's contract (ADR-0011 §2, §4): checks it with the
 * spec's checker, matches it with the code's declarations, and builds the
 * document connect() publishes.
 *
 * @module
 */
import { checkManifest } from "@koopla/spec/validate";
import {
  ConfigError,
  ManifestInvalidError,
  ManifestMismatchError,
  type Mismatch,
  type Problem,
} from "./errors.js";

/** A koopla.json that passed the spec's checker, with its schemas compiled. */
export interface Contract {
  readonly app: string;
  readonly document: Readonly<Record<string, unknown>>;
  /**
   * Checks a value against the schema at a JSON Pointer: an action's input or
   * output, or an event's payload. The problems point into the value.
   */
  check(schema: string, value: unknown): readonly Problem[];
}

/** What the code declared with app.action and app.event. */
export interface Declared {
  readonly actions: Iterable<string>;
  readonly events: Iterable<string>;
}

/**
 * Checks a parsed koopla.json with the spec's checker.
 *
 * @throws {ManifestInvalidError} with the checker's problems.
 */
export function loadContract(doc: unknown): Contract {
  const result = checkManifest(doc);
  if (!result.ok) {
    throw new ManifestInvalidError(result.problems);
  }
  // The checker accepted it, so it is an object with a string app.
  const document = doc as Readonly<Record<string, unknown>>;
  return {
    app: document["app"] as string,
    document,
    check: (schema, value) => result.manifest.check(schema, value),
  };
}

/** The transports this SDK carries (ADR-0031 §7). */
export type TransportKind = "http" | "websocket";

/**
 * Runs connect()'s local steps on koopla.json: the spec's checker, an http or
 * websocket transport, and the names against the declarations.
 *
 * @throws {ManifestInvalidError} if the checker refuses it.
 * @throws {ConfigError} if its transport is neither http nor websocket.
 * @throws {ManifestMismatchError} if name or the declared names differ.
 */
export function prepareContract(
  doc: unknown,
  name: string,
  declared: Declared,
): Contract {
  const contract = loadContract(doc);
  const { kind } = contract.document["transport"] as { kind: string };
  if (kind !== "http" && kind !== "websocket") {
    throw new ConfigError(
      "manifest",
      `koopla.json's transport is "${kind}". This SDK serves "http" and "websocket" only.`,
    );
  }

  const mismatches: Mismatch[] = [];
  if (contract.app !== name) {
    mismatches.push({ kind: "app", name, missingFrom: "manifest" });
  }
  for (const kind of ["action", "event"] as const) {
    const member = kind === "action" ? "actions" : "events";
    const inCode = new Set(declared[member]);
    const inManifest = new Set(Object.keys(contract.document[member] ?? {}));
    const names = [...new Set([...inCode, ...inManifest])].sort();
    for (const n of names) {
      if (!inManifest.has(n)) {
        mismatches.push({ kind, name: n, missingFrom: "manifest" });
      } else if (!inCode.has(n)) {
        mismatches.push({ kind, name: n, missingFrom: "code" });
      }
    }
  }
  if (mismatches.length > 0) {
    throw new ManifestMismatchError(mismatches);
  }
  return contract;
}

/** koopla.json's transport kind, which prepareContract checked. */
export function transportKind(contract: Contract): TransportKind {
  return (contract.document["transport"] as { kind: TransportKind }).kind;
}

/**
 * The document connect() publishes: koopla.json as it is, with transport.url
 * replaced when url is set and nothing else changed (ADR-0011 §3). Only an
 * http transport has a url: the caller passes none for a websocket app
 * (ADR-0031 §7).
 */
export function publishedDocument(
  contract: Contract,
  url: string | undefined,
): Readonly<Record<string, unknown>> {
  if (url === undefined) {
    return contract.document;
  }
  const transport = contract.document["transport"] as object;
  return { ...contract.document, transport: { ...transport, url } };
}
