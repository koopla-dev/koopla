/**
 * Reads the OpenAPI document: a file or a URL, JSON or YAML, and the local
 * references inside it (ADR-0037 §5).
 *
 * @module
 */
import { parse as parseYaml } from "yaml";
import { AdapterError } from "./errors.js";

/** A parsed document, and where it was read from. */
export interface LoadedDocument {
  readonly document: unknown;
  /** Its address when it came from a URL: a relative server resolves against it. */
  readonly url: URL | undefined;
}

/** What reading a document needs from the outside. */
export interface DocumentIO {
  readFile(path: string): Promise<string>;
  fetch(url: URL, init: { signal: AbortSignal }): Promise<Response>;
}

/** How long reading a document from a URL takes at most. */
export const fetchTimeoutMs = 15_000;

/** The largest document read, in characters. */
const maxDocumentChars = 32 * 1024 * 1024;

/**
 * Reads the document `openapi` names: an http(s) URL, or a path that
 * `io.readFile` resolves against the folder of koopla-openapi.json.
 *
 * @throws {AdapterError} `document_unreadable`.
 */
export async function loadDocument(
  openapi: string,
  io: DocumentIO,
): Promise<LoadedDocument> {
  const url = asURL(openapi);
  let text: string;
  try {
    text =
      url === undefined ? await io.readFile(openapi) : await download(url, io);
  } catch (error) {
    throw new AdapterError(
      "document_unreadable",
      `can't read ${openapi}: ${describe(error)}`,
    );
  }
  return { document: parseDocument(text, openapi), url };
}

function asURL(text: string): URL | undefined {
  if (!/^https?:\/\//i.test(text)) {
    return undefined;
  }
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

async function download(url: URL, io: DocumentIO): Promise<string> {
  const res = await io.fetch(url, {
    signal: AbortSignal.timeout(fetchTimeoutMs),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${url.href} answered ${String(res.status)}`);
  }
  return res.text();
}

/** An error and its cause, such as fetch's ECONNREFUSED. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

/**
 * Parses JSON or YAML.
 *
 * @throws {AdapterError} `document_unreadable`.
 */
export function parseDocument(text: string, name: string): unknown {
  if (text.length > maxDocumentChars) {
    throw new AdapterError("document_unreadable", `${name} is over 32 MiB`);
  }
  try {
    return text.trimStart().startsWith("{")
      ? JSON.parse(text)
      : parseYaml(text);
  } catch (error) {
    throw new AdapterError(
      "document_unreadable",
      `${name} is neither JSON nor YAML: ${(error as Error).message}`,
    );
  }
}

/**
 * The value a local reference such as `#/components/schemas/Invoice` names,
 * or undefined when it names nothing or isn't local.
 */
export function resolveLocal(document: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) {
    return undefined;
  }
  let node: unknown = document;
  for (const raw of ref.slice(2).split("/")) {
    let token: string;
    try {
      token = decodeURIComponent(raw)
        .replaceAll("~1", "/")
        .replaceAll("~0", "~");
    } catch {
      return undefined;
    }
    if (
      typeof node !== "object" ||
      node === null ||
      !Object.hasOwn(node, token)
    ) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[token];
  }
  return node;
}

/** Whether a value is a JSON object. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
