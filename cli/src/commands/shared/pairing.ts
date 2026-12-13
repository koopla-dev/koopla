// Pairing an app with its koopla.json, step by step (ADR-0016 §4 to §6):
// reading the manifest, checking the files before anything is sent, the
// exchange, and writing .gitignore then .env.local. pair runs them under its
// own lines and questions, and koopla dev with the code it makes itself
// (ADR-0036 §4). None of them prints.
import { join } from "node:path";
import { ENV_FILE, ENV_FILE_MODE } from "../../env-file.js";
import {
  ManifestRefusedError,
  TIMEOUTS,
  type HubClient,
  type ManifestPairing,
  type RequestOptions,
} from "../../hub/index.js";
import { t, type JsonObject, type JsonValue } from "../../kit/index.js";
import { readManifest } from "../../manifest/index.js";
import type { Exec } from "../../router/index.js";
import {
  EnvFileTrackedError,
  FileUnwritableError,
  ManifestMissingError,
  refusedManifest,
  unreadableManifest,
  yamlManifest,
} from "./pairing-errors.js";
import { readOptional, unwritable, writeAtomic } from "./pairing-files.js";
import {
  askGit,
  GITIGNORE,
  planGitignore,
  type GitignorePlan,
} from "./pairing-gitignore.js";

/** A new .env.local is readable by its owner only. */

/** koopla.json as it is sent: checked, with its app and version. */
export interface AppManifest {
  readonly document: JsonObject;
  readonly app: string;
  readonly version: string;
}

/**
 * koopla.json, checked, with an http transport's url set from
 * KOOPLA_APP_URL. A websocket app has no URL, so it is left alone, as the SDK
 * does (ADR-0031 §7): both publish the same document.
 */
export async function readAppManifest(
  root: string,
  appUrl: string | undefined,
): Promise<AppManifest> {
  const read = await readManifest(root);
  switch (read.kind) {
    case "missing":
      throw new ManifestMissingError();
    case "yaml":
      throw yamlManifest(read.file);
    case "not-json":
    case "invalid":
      throw unreadableManifest(read);
    case "found":
      break;
  }
  let document = read.document;
  const transport = document["transport"];
  if (
    appUrl !== undefined &&
    isObject(transport) &&
    transport["kind"] === "http"
  )
    document = { ...document, transport: { ...transport, url: appUrl } };
  return {
    document,
    app: textOf(document["app"]),
    version: textOf(document["version"]),
  };
}

/**
 * Git's answers and that both files can be written, before anything is
 * sent (ADR-0016 §6): E-ENV-FILE-TRACKED or E-FILE-UNWRITABLE, with the code
 * unspent. Returns the .gitignore change that keeps .env.local out of git.
 */
export async function checkPairingFiles(
  exec: Exec,
  root: string,
  signal: AbortSignal,
): Promise<GitignorePlan> {
  const answer = await askGit(exec, root, ENV_FILE, signal);
  if (answer.kind === "tracked") throw new EnvFileTrackedError(ENV_FILE);
  const gitignore = planGitignore(
    answer,
    await readOptional(root, GITIGNORE),
    ENV_FILE,
  );
  for (const file of gitignore.change === "unchanged"
    ? [ENV_FILE]
    : [GITIGNORE, ENV_FILE]) {
    const reason = await unwritable(root, file);
    if (reason !== undefined)
      throw new FileUnwritableError(file, { spent: false, reason });
  }
  return gitignore;
}

/**
 * The exchange's request options (ADR-0016 §3): 30 s, and what to say when
 * the hub doesn't answer. again: the koopla command line that runs it
 * again, such as ["pair"].
 */
export function exchangeOptions(again: readonly string[]): RequestOptions {
  const runAgain = { label: "run it again", command: t.koopla(...again) };
  return {
    timeout: TIMEOUTS.exchange,
    unreachable: (reason) =>
      reason === "timeout"
        ? {
            why: "The code may be spent.",
            tries: [
              runAgain,
              {
                label:
                  "if the code is spent, get a new one in Settings › Pairing",
              },
            ],
            details: { source: "exchange" },
          }
        : { tries: [runAgain], details: { source: "exchange" } },
  };
}

/**
 * The exchange (ADR-0016 §4): the code and koopla.json for a token. The
 * code is spent once it answers. A manifest the hub refuses is
 * E-MANIFEST-INVALID, the code unspent.
 */
export async function exchange(
  client: HubClient,
  manifest: AppManifest,
  code: string,
  again: readonly string[],
): Promise<ManifestPairing> {
  const sent = {
    request: { code, manifest: manifest.document },
    code,
    app: manifest.app,
    version: manifest.version,
  };
  return client.pair(sent, exchangeOptions(again)).catch((error: unknown) => {
    throw error instanceof ManifestRefusedError
      ? refusedManifest(error.problems, code)
      : error;
  });
}

/**
 * Writes .gitignore, then .env.local, so the token never lands in a file
 * git would pick up. The code is spent: a failure says so, with the new
 * token's prefix to revoke.
 */
export async function savePairing(
  root: string,
  gitignore: GitignorePlan,
  envText: string,
  prefix: string,
): Promise<void> {
  const write = async (file: string, text: string, mode: number) => {
    try {
      await writeAtomic(join(root, file), text, mode);
    } catch (error) {
      throw new FileUnwritableError(
        file,
        { spent: true, prefix },
        { cause: error },
      );
    }
  };
  if (gitignore.change !== "unchanged")
    await write(GITIGNORE, gitignore.text, 0o644);
  await write(ENV_FILE, envText, ENV_FILE_MODE);
}

/** A string member of a checked document, such as app or version. */
function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
