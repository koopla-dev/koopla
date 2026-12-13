// koopla dev's start and stop (spec cli-dev §2, ADR-0036 §3, §4): the
// checks before any hub starts, owning or joining the dev hub, pairing the
// app with its .env.local dev block, loading the rules, and on every way
// out putting .env.local back before the hub stops.
import { unlink } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { versionsDiffer } from "../../daemon/index.js";
import {
  DevHubStartError,
  openDevHub,
  stopDevHub,
  type DevHub,
} from "../../devhub/index.js";
import {
  ENV_FILE,
  parseEnvFile,
  putBackDevBlock,
  readDevBlock,
  writeDevBlock,
  writeEnvFile,
} from "../../env-file.js";
import {
  HubClient,
  parseHubAddress,
  shortAddress,
  TIMEOUTS,
} from "../../hub/index.js";
import {
  t,
  type Span,
  type Text,
  type Ui,
  type Warning,
} from "../../kit/index.js";
import type { Context, FlagSpecs } from "../../router/index.js";
import { hubShadowed, tokenShadowed } from "../shared/env-shadowed.js";
import { ManifestMissingError } from "../shared/pairing-errors.js";
import { readOptional } from "../shared/pairing-files.js";
import type { GitignorePlan } from "../shared/pairing-gitignore.js";
import {
  checkPairingFiles,
  exchange,
  readAppManifest,
  savePairing,
  type AppManifest,
} from "../shared/pairing.js";
import { versionSkew } from "../shared/version-skew.js";
import {
  CLOSING,
  didntLoad,
  joinedLine,
  LOADING,
  loadedLine,
  notLoadedLine,
  notLoadedParts,
  pairedLine,
  pairing,
  STARTING,
  startedLine,
  type Said,
} from "./copy.js";
import {
  DevAlreadyRunningError,
  DevHubStartFailedError,
  noManifestWarning,
  noRulesWarning,
} from "./errors.js";
import { saidLine } from "./log/index.js";
import type { ApplyOutcome } from "./model/index.js";
import {
  applyFolder,
  leaveFolder,
  shownPath,
  type RulesFolder,
} from "./rules.js";

type Ctx = Context<FlagSpecs>;

/** A start or stop line, as the log and the steps print it (§2, §13). */
export function say(ui: Ui, said: Said): void {
  ui.logLine(saidLine(said));
}

/** What the checks found, before any hub starts (ADR-0036 §4). */
export interface Checked {
  /** koopla.json, or null: W-DEV-NO-MANIFEST, nothing is paired. */
  readonly manifest: AppManifest | null;
  /** The .gitignore change that keeps .env.local out of git. */
  readonly gitignore: GitignorePlan | null;
}

/**
 * The folder, checked: a live koopla dev's block in .env.local is
 * E-DEV-ALREADY-RUNNING, a dead one's is put back first; then koopla.json
 * and the files pairing writes (E-ENV-FILE-TRACKED, E-FILE-UNWRITABLE).
 */
export async function checkFolder(
  ctx: Ctx,
  warn: (warning: Warning) => void,
): Promise<Checked> {
  const root = ctx.cwd;
  const text = await readOptional(root, ENV_FILE);
  const block = readDevBlock(text);
  if (block !== undefined && text !== undefined) {
    if (block.pid !== ctx.pid && ctx.kill(block.pid, 0))
      throw new DevAlreadyRunningError(block.pid, ENV_FILE);
    await writeEnvFile(root, putBackDevBlock(text));
  }
  let manifest: AppManifest;
  try {
    const env = parseEnvFile(await readOptional(root, ENV_FILE));
    manifest = await readAppManifest(
      root,
      present(ctx.env["KOOPLA_APP_URL"]) ??
        present(env.values["KOOPLA_APP_URL"]),
    );
  } catch (error) {
    if (!(error instanceof ManifestMissingError)) throw error;
    warn(noManifestWarning());
    return { manifest: null, gitignore: null };
  }
  const gitignore = await checkPairingFiles(ctx.exec, root, ctx.signal);
  return { manifest, gitignore };
}

/**
 * Owns the dev hub or joins it, under "Starting a hub", and says which
 * (§2). A hub that isn't ready is E-DEV-HUB-START.
 */
export async function openHub(
  ctx: Ctx,
  warn: (warning: Warning) => void,
): Promise<DevHub> {
  const hub = await ctx.ui.step(STARTING, () =>
    openDevHub(ctx, { startedIn: ctx.cwd }).catch((error: unknown) => {
      throw error instanceof DevHubStartError
        ? new DevHubStartFailedError(error)
        : error;
    }),
  );
  const shown = shortAddress(hub.url);
  if (hub.kind === "own") {
    say(ctx.ui, startedLine(shown, hub.portTaken));
    if (versionsDiffer(hub.binary.version, ctx.version))
      warn(versionSkew(hub.binary.version, ctx.version, hub.binary.path));
  } else say(ctx.ui, joinedLine(shown, homeShown(ctx, hub.startedIn)));
  return hub;
}

/** The operator's client of the dev hub, on a signal. */
export function clientOf(
  ctx: Ctx,
  hub: DevHub,
  signal: AbortSignal = ctx.signal,
): HubClient {
  return new HubClient(hub.url, {
    fetch: ctx.fetch,
    signal,
    command: "dev",
    token: hub.token,
  });
}

/** The app this session paired, and what .env.local was before. */
export interface Paired {
  readonly app: string;
  readonly at: number;
  /** .env.local existed before the dev block: put back, it stays. */
  readonly existed: boolean;
}

/**
 * Pairs the app with the operator token (ADR-0036 §4): a code with the
 * default scopes, pair's exchange, then .gitignore and the dev block.
 */
export async function pairApp(
  ctx: Ctx,
  hub: DevHub,
  checked: Checked & { readonly manifest: AppManifest },
  warn: (warning: Warning) => void,
): Promise<Paired> {
  const { manifest } = checked;
  const root = ctx.cwd;
  const client = clientOf(ctx, hub);
  const done = await ctx.ui.step(pairing(manifest.app), async () => {
    const code = await client.createPairingCode({ timeout: TIMEOUTS.read });
    const paired = await exchange(client, manifest, code, ["dev"]);
    const before = await readOptional(root, ENV_FILE);
    const block = writeDevBlock(
      before,
      { token: paired.secret, hub: hub.url },
      ctx.pid,
    );
    await savePairing(
      root,
      checked.gitignore ?? { change: "unchanged" },
      block.text,
      paired.token.prefix,
    );
    return { paired, existed: before !== undefined };
  });
  say(
    ctx.ui,
    pairedLine(
      manifest.app,
      shortAddress(hub.url),
      done.paired.manifest.actions,
      done.paired.manifest.events,
    ),
  );
  if (present(ctx.env["KOOPLA_TOKEN"]) !== undefined)
    warn(tokenShadowed(ENV_FILE));
  const envHub = present(ctx.env["KOOPLA_HUB"]);
  if (envHub !== undefined) {
    const parsed = parseHubAddress(envHub);
    if (!parsed.ok || parsed.url !== hub.url)
      warn(hubShadowed(envHub, hub.url));
  }
  return { app: manifest.app, at: ctx.now(), existed: done.existed };
}

/**
 * Loads the rules folder under "Loading rules" (§2): the loaded line,
 * W-DEV-NO-RULES, or the files that didn't load. The hub keeps its set
 * when one doesn't.
 */
export async function loadRules(
  ctx: Ctx,
  client: HubClient,
  folder: RulesFolder,
  warn: (warning: Warning) => void,
): Promise<ApplyOutcome> {
  const outcome = await ctx.ui.step(LOADING, () => applyFolder(client, folder));
  const shown = `${shownPath(folder, folder.path)}/`;
  const broken = outcome.files.filter((f) => f.problems.length > 0);
  const rules = outcome.files.reduce((n, f) => n + f.rules.length, 0);
  if (outcome.kind === "refused" && broken.length > 0) {
    say(ctx.ui, notLoadedLine(broken.length));
    for (const file of broken)
      ctx.ui.logLine({
        symbol: "failed",
        subject: didntLoad(file.path),
        detail: notLoadedParts(file.problems[0]?.line ?? null),
        problems: file.problems.map((p) => ({ at: p.at, message: p.message })),
      });
  } else if (outcome.files.length === 0) warn(noRulesWarning(shown));
  else say(ctx.ui, loadedLine(rules, shown));
  return outcome;
}

/**
 * .env.local as it was: the dev block put back, or the file removed when
 * the block was all there was and koopla dev made it (ADR-0036 §4).
 */
export async function putBack(root: string, paired: Paired): Promise<void> {
  const text = await readOptional(root, ENV_FILE);
  if (text === undefined) return;
  const back = putBackDevBlock(text);
  if (back === text) return;
  if (back === "" && !paired.existed) await unlink(join(root, ENV_FILE));
  else await writeEnvFile(root, back);
}

/** The counts of the stop line, for the hub this session owned. */
export interface Counts {
  readonly events: number;
  readonly failed: number;
}

/**
 * GET /api/v1/event-stats with the smallest range that covers the
 * session (ADR-0036 §8), before the hub stops. Null when it doesn't answer.
 */
export async function countsOf(
  client: HubClient,
  durationMs: number,
): Promise<Counts | null> {
  const range =
    durationMs <= 15 * MINUTE
      ? "15m"
      : durationMs <= 60 * MINUTE
        ? "1h"
        : durationMs <= 24 * 60 * MINUTE
          ? "24h"
          : "7d";
  try {
    const stats = await client.eventStats(
      { range },
      { timeout: TIMEOUTS.read },
    );
    return { events: stats.events, failed: stats.failed };
  } catch {
    return null;
  }
}

const MINUTE = 60_000;

/**
 * Lets go of the hub: a joined session takes its folder's rules off it;
 * an owner stops it. Neither throws: the hub may be gone already.
 */
export async function closeHub(
  ctx: Ctx,
  hub: DevHub,
  client: HubClient,
  folder: RulesFolder,
): Promise<void> {
  if (hub.kind === "joined") {
    await leaveFolder(client, folder).catch(() => undefined);
    return;
  }
  await stopDevHub(ctx, hub);
}

/**
 * The closing hint under the stop line, for ui.note (§2): its parts behind
 * separators, which an empty detail puts in.
 */
export function closingText(): Text {
  return CLOSING.flatMap((part, i) => [
    ...(i === 0 ? [] : [t.detail("")]),
    ...partsOf(part),
  ]);
}

function partsOf(text: Text): readonly (string | Span)[] {
  return typeof text === "string" || "role" in text ? [text] : text;
}

/** A folder as the view shows another session's: with ~ inside home. */
export function homeShown(ctx: Pick<Ctx, "homedir">, path: string): string {
  const rest = relative(ctx.homedir, path);
  if (rest === "" || rest.startsWith("..") || isAbsolute(rest)) return path;
  return `~/${rest.split(sep).join("/")}`;
}

function present(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}
