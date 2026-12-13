/**
 * What both commands read: koopla-openapi.json, the OpenAPI document it
 * names, and the koopla.json beside it (ADR-0037 §3).
 *
 * @module
 */
import { parseConfig, type Config } from "./config.js";
import { isObject, loadDocument } from "./document.js";
import { AdapterError } from "./errors.js";
import { translate, type Manifest, type Translation } from "./translate.js";

/** The files beside koopla-openapi.json, by their path relative to it. */
export interface Files {
  /** The file's text, or undefined when there is no such file. */
  read(path: string): Promise<string | undefined>;
  write(path: string, text: string): Promise<void>;
}

export interface Source {
  readonly config: Config;
  readonly document: unknown;
  readonly documentURL: URL | undefined;
}

/** The version a new koopla.json starts at, as `koopla init` writes it. */
export const firstVersion = "0.1.0";

/**
 * Reads the config and the document it names.
 *
 * @throws {AdapterError} `config_invalid` or `document_unreadable`.
 */
export async function readSource(
  files: Files,
  fetch: typeof globalThis.fetch,
  configPath: string,
): Promise<Source> {
  const text = await files.read(configPath);
  if (text === undefined) {
    throw new AdapterError(
      "config_invalid",
      `${configPath} doesn't exist. Write it first: it lists the actions to expose.`,
    );
  }
  const config = parseConfig(text);
  const loaded = await loadDocument(config.openapi, {
    readFile: async (path) => {
      const content = await files.read(path);
      if (content === undefined) {
        throw new Error("no such file");
      }
      return content;
    },
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        headers: {
          Accept: "application/json, application/yaml;q=0.9, */*;q=0.1",
        },
      }),
  });
  return { config, document: loaded.document, documentURL: loaded.url };
}

/** The koopla.json on disk. */
export interface Contract {
  /** The file's content, or undefined when there is none. */
  readonly manifest: Manifest | undefined;
  /** Its version, or the first one for a file that isn't there. */
  readonly version: string;
}

/** Reads koopla.json. A file that isn't a manifest counts as none. */
export async function readContract(files: Files): Promise<Contract> {
  const text = await files.read("koopla.json");
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    return { manifest: undefined, version: firstVersion };
  }
  const version = parsed["version"];
  return {
    manifest: parsed,
    version: typeof version === "string" ? version : firstVersion,
  };
}

/** Translates the source into the manifest koopla.json should hold. */
export function translateSource(source: Source, version: string): Translation {
  return translate(source.document, source.config, version, source.documentURL);
}
