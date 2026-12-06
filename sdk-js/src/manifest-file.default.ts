/**
 * #manifest-file outside Node: there is no file system to read koopla.json
 * from, so bundles for edge runtimes never contain node:fs (ADR-0011 §3).
 *
 * @module
 */
import { ConfigError } from "./errors.js";

/** @throws {ConfigError} always: pass the manifest option instead. */
export function readManifestFile(): Promise<unknown> {
  return Promise.reject(
    new ConfigError(
      "manifest",
      'This runtime can\'t read koopla.json. Pass it as manifest: import manifest from "./koopla.json" with { type: "json" }.',
    ),
  );
}
