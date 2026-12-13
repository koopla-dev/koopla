// Where the test finds what it runs. It imports no package's code: it runs
// the hub binary, the CLI's bin and the examples' scripts (ADR-0018 §4).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const root = join(import.meta.dirname, "../..");
export const examples = join(root, "examples");

/** The uv workspace's Python, which make install syncs (ADR-0033 §13). */
export const python = join(root, ".venv/bin/python");

/** Built by make e2e, without the dashboard. */
export const hubBinary = join(root, "bin/koopla-hub");

/** koopla-openapi, built by make e2e (ADR-0037 §9). */
export const adapterBin = join(root, "adapters/openapi/dist/src/bin.js");

/** The koopla bin, found through the koopla package's package.json. */
export const kooplaBin = ((): string => {
  const manifest = createRequire(import.meta.url).resolve(
    "koopla/package.json",
  );
  const { bin } = JSON.parse(readFileSync(manifest, "utf8")) as {
    bin: { koopla: string };
  };
  return join(dirname(manifest), bin.koopla);
})();
