// koopla dev (ADR-0033, spec cli-dev): a throwaway hub, this app paired
// with it, the rules folder loaded and reloaded on save, and the traffic
// live, in a full screen, a log or JSON Lines, until it is quit. start.ts
// holds the steps before and after, session.ts the loop between them.
import type { DevHub } from "../../devhub/index.js";
import { shortAddress } from "../../hub/index.js";
import {
  CancelledError,
  CliError,
  errorJson,
  InternalError,
  plainText,
  runnerOf,
  t,
  utf8Locale,
  warningJson,
  type Warning,
} from "../../kit/index.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type FlagSpecs,
  type Outcome,
  type Result,
} from "../../router/index.js";
import { canOpenBrowser } from "../../open-url.js";
import { clockIn } from "./clock.js";
import { leftLine, stoppedLine, tooSmall } from "./copy.js";
import { editorOf } from "./editor.js";
import { failedRecord, startedRecord, stoppedRecord } from "./log/index.js";
import { rulesFolder } from "./rules.js";
import { MIN_SIZE, runSession, type SessionEnd, type View } from "./session.js";
import {
  checkFolder,
  clientOf,
  closeHub,
  closingText,
  countsOf,
  homeShown,
  loadRules,
  openHub,
  pairApp,
  putBack,
  say,
  type Counts,
  type Paired,
} from "./start.js";

const flags = {
  log: {
    type: "boolean",
    help: "Print a log instead of the full-screen view",
  },
} as const satisfies FlagSpecs;

type Ctx = Context<typeof flags>;

/** What --json's last record and the outcome carry. */
type DevResult = Result & {
  readonly hub: string | null;
  readonly joined: boolean;
  readonly paired: string | null;
};

export const dev = defineCommand({
  path: ["dev"],
  group: "start",
  summary: "Watch apps, events and rules live",
  flags,
  streams: true,
  run: async (ctx) => session(ctx),
});

/** How the run went, so far: what the way out has to undo. */
interface Run {
  readonly began: number;
  readonly warnings: Warning[];
  /** The hub to let go of, until it is. */
  hub: DevHub | null;
  /** The hub's URL once it opened. */
  url: string | null;
  /** A joined hub's owner's folder, as shown: ~/invoicer. */
  startedIn: string | null;
  paired: Paired | null;
}

async function session(ctx: Ctx): Promise<Outcome<DevResult>> {
  const run: Run = {
    began: ctx.now(),
    warnings: [],
    hub: null,
    url: null,
    startedIn: null,
    paired: null,
  };
  const warn = (warning: Warning): void => {
    run.warnings.push(warning);
    ctx.ui.warn(warning);
  };
  const choice = viewOf(ctx);
  let end: SessionEnd;
  try {
    const checked = await checkFolder(ctx, warn);
    const hub = await openHub(ctx, warn);
    run.hub = hub;
    run.url = hub.url;
    if (hub.kind === "joined") run.startedIn = homeShown(ctx, hub.startedIn);
    if (checked.manifest !== null)
      run.paired = await pairApp(
        ctx,
        hub,
        { ...checked, manifest: checked.manifest },
        warn,
      );
    const client = clientOf(ctx, hub);
    const folder = rulesFolder(ctx.cwd, ctx.homedir);
    const loaded = await loadRules(ctx, client, folder, warn);
    ctx.ui.record(
      startedRecord(ctx.now(), {
        hub: hub.url,
        joined: hub.kind === "joined",
        paired: run.paired?.app ?? null,
        rules:
          loaded.kind === "refused"
            ? 0
            : loaded.files.reduce((n, f) => n + f.rules.length, 0),
        warnings: run.warnings.map(startedWarning),
      }),
    );
    if (choice.tooSmall !== null) {
      const said = tooSmall(choice.tooSmall.columns, choice.tooSmall.rows);
      ctx.ui.line(said.symbol, said.subject, said.detail);
    }
    end = await runSession({
      host: ctx,
      client,
      folder,
      config: {
        hub: hub.url,
        joined: hub.kind === "joined",
        paired:
          run.paired === null
            ? null
            : { app: run.paired.app, at: run.paired.at },
        editor: editorOf(ctx.env) !== null,
        opener: canOpenBrowser(ctx.platform, ctx.env),
        now: ctx.now(),
      },
      view: choice.view,
      canGrow: choice.canGrow,
      look: {
        color: ctx.modes.stdout.kind === "pretty",
        glyphs: utf8Locale(ctx.env),
        runner: runnerOf(ctx.env),
        clock: clockIn(ctx.env["TZ"]),
      },
      editor: editorOf(ctx.env),
      hub: shortAddress(hub.url),
      startedIn: run.startedIn,
      child:
        hub.kind === "own" ? { exited: hub.child.exited, log: hub.log } : null,
      loaded,
    });
  } catch (error) {
    await letGo(ctx, run);
    return failure(ctx, run, error);
  }
  if (end.kind === "stopped") {
    await letGo(ctx, run);
    return failure(ctx, run, end.error);
  }
  const { url } = run;
  const counts = await letGo(ctx, run);
  stopped(ctx, run, url, counts);
  if (end.code !== 0)
    throw new CancelledError(end.code === 143 ? "SIGTERM" : "SIGINT");
  return done(resultOf(run));
}

/** The view spec cli-dev §1 picks, and whether the full screen can come later. */
function viewOf(ctx: Ctx): {
  readonly view: View;
  readonly canGrow: boolean;
  readonly tooSmall: { readonly columns: number; readonly rows: number } | null;
} {
  if (ctx.modes.stdout.kind === "json")
    return { view: "json", canGrow: false, tooSmall: null };
  const tty = ctx.terminal.isTTY;
  const screen =
    ctx.flags.log !== true &&
    tty.stdin &&
    tty.stdout &&
    ctx.env["TERM"] !== "dumb";
  if (!screen) return { view: "log", canGrow: false, tooSmall: null };
  const size = ctx.terminal.size();
  return size.columns >= MIN_SIZE.columns && size.rows >= MIN_SIZE.rows
    ? { view: "screen", canGrow: true, tooSmall: null }
    : { view: "log", canGrow: true, tooSmall: size };
}

/**
 * Every way out (ADR-0033 §4): .env.local put back while the hub still
 * runs, then the hub let go of. An owner reads the stop line's counts
 * before it stops the hub. It uses a signal of its own: the run's may be
 * aborted by now.
 */
async function letGo(ctx: Ctx, run: Run): Promise<Counts | null> {
  const { hub, paired } = run;
  if (paired !== null) await putBack(ctx.cwd, paired);
  if (hub === null) return null;
  const client = clientOf(ctx, hub, new AbortController().signal);
  const counts =
    hub.kind === "own" ? await countsOf(client, ctx.now() - run.began) : null;
  await closeHub(ctx, hub, client, rulesFolder(ctx.cwd, ctx.homedir));
  run.hub = null;
  return counts;
}

/** The stop line, the closing hint and the last record (spec §2, §13.3). */
function stopped(ctx: Ctx, run: Run, url: string, counts: Counts | null): void {
  const shown = shortAddress(url);
  const duration = ctx.now() - run.began;
  if (run.startedIn !== null) say(ctx.ui, leftLine(shown, run.startedIn));
  else {
    const line = stoppedLine(
      shown,
      counts?.events ?? 0,
      duration,
      counts?.failed ?? 0,
    );
    say(ctx.ui, counts === null ? { ...line, detail: [] } : line);
  }
  ctx.ui.note(closingText());
  ctx.ui.record(
    stoppedRecord(ctx.now(), {
      events: counts?.events ?? null,
      failed: counts?.failed ?? null,
      durationMs: duration,
      warnings: run.warnings.map(warningJson),
      next: [plainText(t.koopla("rules", "apply"))],
    }),
  );
}

/**
 * A run that ended with an error: --json's last record is it, and the
 * error block prints as any command's (cli.ts). A Ctrl-C during the start
 * stays a cancel.
 */
function failure(ctx: Ctx, run: Run, thrown: unknown): Outcome<DevResult> {
  if (thrown instanceof CancelledError || ctx.signal.aborted) throw thrown;
  const error =
    thrown instanceof CliError
      ? thrown
      : new InternalError({ cause: thrown }, ["dev"]);
  ctx.ui.record(failedRecord(ctx.now(), errorJson(error)));
  return failed(resultOf(run), error);
}

/** A warning as the started record lists it: as --json words it anywhere. */
function startedWarning(warning: Warning): {
  readonly code: string;
  readonly message: string;
} {
  const { message } = warningJson(warning);
  return {
    code: warning.code,
    message: typeof message === "string" ? message : "",
  };
}

function resultOf(run: Run): DevResult {
  return {
    hub: run.url,
    joined: run.startedIn !== null,
    paired: run.paired?.app ?? null,
  };
}
