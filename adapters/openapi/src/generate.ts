/**
 * `koopla-openapi generate`: the config and the document → koopla.json
 * (ADR-0037 §3, §5.6).
 *
 * @module
 */
import { canonical, differences } from "./drift.js";
import { AdapterError, AdapterErrors } from "./errors.js";
import {
  readContract,
  readSource,
  translateSource,
  type Files,
} from "./source.js";

export interface GenerateOptions {
  readonly files: Files;
  readonly fetch: typeof globalThis.fetch;
  /** The path of koopla-openapi.json, relative to `files`. */
  readonly configPath: string;
  /** Write nothing, and fail when koopla.json would change. */
  readonly check: boolean;
  /** Where the lines a person reads go. */
  readonly out: (line: string) => void;
}

/**
 * Writes koopla.json, or with `check` only checks it. `version` stays as it
 * is: the first run writes 0.1.0, and a later run that changes the contract
 * warns until a person bumps it (ADR-0014 §5).
 *
 * @throws {AdapterErrors} when the document or the config can't be
 *   translated.
 * @throws {AdapterError} `koopla_json_stale` with `check`, when koopla.json
 *   would change; `document_unreadable` or `config_invalid`.
 */
export async function generate(options: GenerateOptions): Promise<void> {
  const { files, out } = options;
  const source = await readSource(files, options.fetch, options.configPath);
  const contract = await readContract(files);
  const translation = translateSource(source, contract.version);
  if (!translation.ok) {
    throw new AdapterErrors(translation.errors);
  }

  for (const d of translation.dropped) {
    out(
      `! ${d.action === undefined ? "" : `${d.action}: `}left out the pattern ${JSON.stringify(d.pattern)} at ${d.at}: ${d.message.replace(/^must be a portable pattern/, "not portable")}. The upstream still checks it.`,
    );
  }

  const { manifest } = translation;
  const previous = contract.manifest;
  const same =
    previous !== undefined && canonical(manifest) === canonical(previous);
  const names = Object.keys(manifest["actions"] as object);
  const version = contract.version;
  const described = `${String(manifest["app"])} ${version}, ${plural(names.length, "action")} from ${source.config.openapi}`;

  if (options.check) {
    if (!same) {
      throw new AdapterError(
        "koopla_json_stale",
        previous === undefined
          ? "koopla.json doesn't exist. Run koopla-openapi generate."
          : `koopla.json is out of date with ${source.config.openapi}: ${differences(manifest, previous).join(", ")} changed. Run koopla-openapi generate.`,
      );
    }
    out(`✓ koopla.json is up to date: ${described}`);
  } else if (same) {
    out(`✓ koopla.json is up to date: ${described}`);
  } else {
    await files.write("koopla.json", `${JSON.stringify(manifest, null, 2)}\n`);
    if (previous !== undefined) {
      out(
        `! koopla.json changed but version is still ${version}. If a hub already has ${version}, bump it (major if callers break; koopla test tells you).`,
      );
    }
    out(`✓ Wrote koopla.json: ${described}`);
  }

  const width = Math.max(...names.map((n) => n.length));
  for (const name of names) {
    const route = translation.routes.get(name);
    out(`  ${name.padEnd(width)}  ${route?.operation ?? ""}`);
  }
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}
