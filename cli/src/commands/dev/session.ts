// The one impure loop of koopla dev (ADR-0036 §5): it owns the stream and
// reconnects it, runs the model's effects (reads, applies, replays, the
// preview, the sign-in link, the editor), watches the rules folder, keeps
// the wake times, and feeds every result back to the model as a message.
// The full screen paints through ScreenLoop at most 10 times a second; the
// log views print each transition once its problem reads are in. Time
// comes from ctx.now and waiting from ctx.sleep: no timer of its own.
import { existsSync } from "node:fs";
import type { CompatFinding, ReplayRequest } from "@koopla/spec/types";
import { readLoggedError } from "../../devhub/index.js";
import {
  ReplayRefusedError,
  TIMEOUTS,
  type HubClient,
} from "../../hub/index.js";
import {
  CliError,
  KeyDecoder,
  type Grid,
  plainText,
  type Key,
  type Ui,
} from "../../kit/index.js";
import type {
  Sleep,
  Spawn,
  Terminal,
  Watch,
  Watcher,
} from "../../router/index.js";
import { tooSmall, VIEW_FAILED } from "./copy.js";
import { editorRun } from "./editor.js";
import { DevHubStoppedError } from "./errors.js";
import { linesOf, readFor, recordsOf, type Reads } from "./log/index.js";
import {
  initialState,
  update,
  type ApplyOutcome,
  type Config,
  type Effect,
  type MsgBody,
  type State,
  type Transition,
} from "./model/index.js";
import {
  applyFolder,
  RULES_FOLDER,
  testRule,
  type RulesFolder,
} from "./rules.js";
import { ScreenLoop, type Look } from "./screen/index.js";

/** Where the session shows itself. */
export type View = "screen" | "log" | "json";

/** The smallest terminal the full screen draws on (spec cli-dev §11). */
export const MIN_SIZE = { columns: 100, rows: 24 } as const;
/** How long a terminal must stay big enough before the screen comes back (§1). */
export const GROW_MS = 300;
/** How often the clock ticks (ADR-0036 §5). */
export const TICK_MS = 1000;
/** Reads a log line may wait for, at once (ADR-0036 §5). */
export const READS_AT_ONCE = 4;
/** How long a log line waits for its reads before it prints without them. */
export const READ_WAIT_MS = 5000;
/** Failed reads of GET /api/v1/hub, a second apart, before the hub counts as stopped (§3). */
export const HUB_READS = 3;
export const HUB_READ_GAP_MS = 1000;

/** What the session needs from the run: a slice of the command's context. */
export interface SessionHost {
  readonly ui: Ui;
  readonly cwd: string;
  readonly now: () => number;
  readonly sleep: Sleep;
  readonly signal: AbortSignal;
  readonly spawn: Spawn;
  readonly terminal: Terminal;
  readonly watch: Watch;
  /** Opens an address in the browser: false when it could not (ADR-0036 §9). */
  readonly openBrowser: (url: string) => Promise<boolean>;
}

export interface SessionOptions {
  readonly host: SessionHost;
  /** The operator's client of the dev hub, on the run's signal. */
  readonly client: HubClient;
  readonly folder: RulesFolder;
  readonly config: Config;
  /** The view it starts in. */
  readonly view: View;
  /**
   * The full screen could run here, so a log started for a small terminal
   * opens it once the terminal is big enough (spec §1).
   */
  readonly canGrow: boolean;
  /** How the full screen looks; its clock is the log's too. */
  readonly look: Look;
  /** $VISUAL or $EDITOR in words, or null. */
  readonly editor: readonly string[] | null;
  /** The hub as the view names it: localhost:7400. */
  readonly hub: string;
  /** A joined session: the owner's folder as shown, for E-DEV-HUB-STOPPED. */
  readonly startedIn: string | null;
  /** An owned hub: its exit, and its log for why it stopped. */
  readonly child: {
    readonly exited: Promise<number | null>;
    readonly log: string;
  } | null;
  /** The first apply, which the start lines already said. */
  readonly loaded: ApplyOutcome | null;
  /** Each grid the full screen painted: what a test reads its frames from. */
  readonly painted?: (grid: Grid) => void;
}

/** How a session ended. */
export type SessionEnd =
  /** q (0), Ctrl-C (130) or SIGTERM (143). */
  | { readonly kind: "quit"; readonly code: 0 | 130 | 143 }
  /** The hub stopped under it. */
  | { readonly kind: "stopped"; readonly error: DevHubStoppedError };

/** Runs the session until it is quit or its hub stops. */
export function runSession(options: SessionOptions): Promise<SessionEnd> {
  return new Session(options).run();
}

/** A log line waiting for what it prints with (ADR-0036 §5). */
interface Pending {
  readonly tr: Transition;
  reads: Reads;
  done: boolean;
  /** When it prints whatever has arrived. */
  readonly until: number;
}

interface Timer {
  readonly at: number;
  readonly run: () => void;
}

const READ = { timeout: TIMEOUTS.read } as const;
const NO_VIEW = { page: 1, scrollMax: 0 } as const;

class Session {
  readonly #o: SessionOptions;
  readonly #host: SessionHost;
  #state: State;
  #view: View;
  #loop: ScreenLoop | null = null;
  readonly #decoder = new KeyDecoder();
  #end: SessionEnd | null = null;

  /** Work for the loop, each run in order when it drains. */
  #inbox: (() => void)[] = [];
  #ready: (() => void) | null = null;
  #timers: Timer[] = [];
  #tick: number;
  #applyAt: number | null = null;
  #applying = false;
  #applyAgain = false;
  #growAt: number | null = null;

  #log: Pending[] = [];
  #reading = 0;
  #queued: (() => void)[] = [];

  #stream: AbortController | null = null;
  #hubFailures = 0;
  #watcher: Watcher | null = null;
  #editing = false;
  /** What the terminal is in: the alternate screen, raw mode, or neither. */
  #terminal: "screen" | "raw" | "cooked" = "cooked";
  readonly #stops: (() => void)[] = [];

  constructor(options: SessionOptions) {
    this.#o = options;
    this.#host = options.host;
    this.#state = initialState(options.config);
    this.#view = options.view;
    this.#tick = this.#now() + TICK_MS;
  }

  async run(): Promise<SessionEnd> {
    const host = this.#host;
    const aborted = new Promise<void>((resolve) => {
      if (host.signal.aborted) resolve();
      host.signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true },
      );
    });
    this.#stops.push(
      host.terminal.onKeys((bytes) => {
        this.#push(() => {
          this.#keys(bytes);
        });
      }),
      host.terminal.onResize(() => {
        this.#push(() => {
          this.#resized();
        });
      }),
    );
    this.#show(this.#view);
    if (this.#o.loaded !== null) this.#loaded(this.#o.loaded);
    this.#watchRules();
    this.#startStream();
    const child = this.#o.child;
    if (child !== null)
      void child.exited.then(() => {
        this.#push(() => {
          this.#hubExited(child.log);
        });
      });
    try {
      while (this.#end === null) {
        this.#drain();
        if (this.#ended()) continue;
        if (host.signal.aborted) {
          this.#end = {
            kind: "quit",
            code: host.signal.reason === "SIGTERM" ? 143 : 130,
          };
          break;
        }
        this.#fire();
        if (this.#inbox.length > 0) continue;
        this.#paint();
        this.#printLog(false);
        if (this.#inbox.length > 0) continue;
        const wait = Math.max(0, this.#deadline() - this.#now());
        await Promise.race([
          new Promise<void>((resolve) => {
            this.#ready = resolve;
          }),
          host.sleep(wait),
          aborted,
        ]);
        this.#ready = null;
      }
    } finally {
      this.#close();
    }
    this.#printLog(true);
    return this.#end;
  }

  #now(): number {
    return this.#host.now();
  }

  /** Work for the loop: from a stream, a read, a key or a watcher. */
  #push(job: () => void): void {
    this.#inbox.push(job);
    this.#ready?.();
  }

  #drain(): void {
    while (this.#inbox.length > 0 && this.#end === null) {
      const job = this.#inbox.shift();
      job?.();
    }
  }

  /** A key, a stop or the hub's end may have ended it while it drained. */
  #ended(): boolean {
    return this.#end !== null;
  }

  /** A message to the model: the next state, its effects and transitions. */
  #send(body: MsgBody, quiet = false): void {
    const step = update(this.#state, { ...body, now: this.#now() });
    this.#state = step.state;
    for (const effect of step.effects) this.#effect(effect);
    this.#transitions(step.transitions, quiet);
    this.#loop?.changed(this.#now());
  }

  /**
   * The first apply, which the start lines said: it fills the rules, its
   * records go to JSON Lines, and the log and the screen say nothing more.
   */
  #loaded(outcome: ApplyOutcome): void {
    const toast = this.#state.toast;
    this.#send({ type: "applied", outcome }, true);
    this.#state = { ...this.#state, toast };
  }

  // ---------------------------------------------------------------- timers

  #at(at: number, run: () => void): void {
    this.#timers.push({ at, run });
  }

  /** Runs what is due now: the tick, an apply, a lone Esc, wakes. */
  #fire(): void {
    const now = this.#now();
    if (now >= this.#tick) {
      while (this.#tick <= now) this.#tick += TICK_MS;
      this.#send({ type: "tick" });
    }
    if (this.#applyAt !== null && now >= this.#applyAt) {
      this.#applyAt = null;
      this.#apply();
    }
    const esc = this.#decoder.deadline();
    if (esc !== null && now >= esc)
      for (const key of this.#decoder.flush(now)) this.#key(key);
    if (this.#growAt !== null && now >= this.#growAt) {
      this.#growAt = null;
      this.#grow();
    }
    const due = this.#timers.filter((t) => t.at <= now);
    this.#timers = this.#timers.filter((t) => t.at > now);
    for (const timer of due) timer.run();
  }

  /** When something is next due. */
  #deadline(): number {
    const now = this.#now();
    const head = this.#log[0];
    const times = [
      this.#tick,
      this.#applyAt,
      this.#growAt,
      this.#decoder.deadline(),
      this.#view === "screen" && !this.#editing
        ? (this.#loop?.dueAt(now) ?? null)
        : null,
      head !== undefined && !head.done ? head.until : null,
      ...this.#timers.map((t) => t.at),
    ];
    return Math.min(...times.filter((t): t is number => t !== null));
  }

  // --------------------------------------------------------------- effects

  #effect(effect: Effect): void {
    const { client } = this.#o;
    switch (effect.type) {
      case "read-apps":
        this.#ask(
          () => client.apps(READ),
          (list) => ({ type: "apps", apps: list.apps }),
        );
        break;
      case "read-app": {
        const { app, version } = effect;
        this.#ask(
          () =>
            Promise.all([
              client.manifest(app, version, READ).catch(() => null),
              client.appCheck(app, READ).catch(() => null),
            ]),
          ([manifest, check]) => ({ type: "app-detail", app, manifest, check }),
        );
        break;
      }
      case "read-rules":
        this.#ask(
          () =>
            Promise.all([client.activeRules(READ), client.ruleStates(READ)]),
          ([set, states]) => ({ type: "rules", set, states: states.rules }),
        );
        break;
      case "read-page":
        this.#ask(
          () => client.events({ limit: 200 }, READ),
          (page) => ({ type: "page", events: page.events }),
        );
        break;
      case "read-event": {
        const { id } = effect;
        this.#ask(
          () => client.event(id, READ),
          (detail) => ({ type: "event-detail", detail }),
          (error) => ({ type: "event-failed", id, problem: problemOf(error) }),
        );
        break;
      }
      case "apply":
        this.#applyAt = this.#now() + effect.delayMs;
        break;
      case "replay":
        this.#replay(effect.request);
        break;
      case "poll-replay": {
        const { id } = effect;
        this.#at(this.#now() + effect.delayMs, () => {
          this.#ask(
            () =>
              client.replay(id, {
                timeout: TIMEOUTS.read,
                failed: VIEW_FAILED.replay,
              }),
            (replay) => ({ type: "replay-progress", replay }),
            (error) => ({
              type: "replay-refused",
              code: "error",
              problem: problemOf(error),
            }),
          );
        });
        break;
      }
      case "preview": {
        const { rule, file } = effect;
        this.#ask(
          () => testRule(client, this.#o.folder, rule, file),
          (preview) => ({ type: "preview", rule, preview }),
          (error) => ({
            type: "preview-failed",
            rule,
            problem: problemOf(error),
          }),
        );
        break;
      }
      case "open":
        void this.#open(effect.url);
        break;
      case "edit":
        void this.#edit(effect.file, effect.line);
        break;
      case "wake":
        this.#at(effect.at, () => {
          this.#send({ type: "wake" });
        });
        break;
      case "quit":
        this.#end ??= { kind: "quit", code: effect.code };
        break;
    }
  }

  /**
   * Runs a read, and sends its answer, or its failure when failed says how.
   * A read that fails otherwise sends nothing: the stream's reconnect says
   * when the hub is gone.
   */
  #ask<T>(
    work: () => Promise<T>,
    then: (value: T) => MsgBody,
    failed?: (error: unknown) => MsgBody,
  ): void {
    work().then(
      (value) => {
        this.#push(() => {
          this.#send(then(value));
        });
      },
      (error: unknown) => {
        if (failed !== undefined && !this.#host.signal.aborted)
          this.#push(() => {
            this.#send(failed(error));
          });
      },
    );
  }

  /** r: one request with the current rules, no plan (ADR-0036 §10). */
  #replay(request: ReplayRequest): void {
    this.#ask(
      () =>
        this.#o.client.startReplay(request, {
          timeout: TIMEOUTS.replay,
          failed: VIEW_FAILED.replay,
        }),
      (started) => ({ type: "replay-started", started }),
      (error) => ({
        type: "replay-refused",
        code: error instanceof ReplayRefusedError ? error.conflict : "error",
        problem: problemOf(error),
      }),
    );
  }

  /** Applies the folder: one at a time, the latest save last (ADR-0036 §7). */
  #apply(): void {
    if (this.#applying) {
      this.#applyAgain = true;
      return;
    }
    this.#applying = true;
    applyFolder(this.#o.client, this.#o.folder)
      .then(
        (outcome) => {
          this.#push(() => {
            this.#send({ type: "applied", outcome });
          });
        },
        // The hub stays on its rules; the next save tries again.
        () => undefined,
      )
      .finally(() => {
        this.#push(() => {
          this.#applying = false;
          if (this.#applyAgain) {
            this.#applyAgain = false;
            this.#apply();
          }
        });
      });
  }

  /** o: a sign-in link for the page, opened; toasts show it without (§9). */
  async #open(url: string): Promise<void> {
    let target = url;
    try {
      const link = await this.#o.client.signInLink({
        timeout: TIMEOUTS.read,
        failed: VIEW_FAILED.signIn,
      });
      target = `${url}#sign-in=${link.secret}`;
    } catch {
      // The dashboard then asks for the token itself.
    }
    await this.#host.openBrowser(target);
  }

  /**
   * e: the full screen steps aside while the editor runs with the terminal,
   * and comes back with every cell painted (ADR-0036 §6). The stream keeps
   * feeding the model meanwhile.
   */
  async #edit(file: string, line: number): Promise<void> {
    const { editor } = this.#o;
    if (editor === null || this.#editing || this.#view !== "screen") return;
    const run = editorRun(editor, file, line);
    this.#editing = true;
    this.#host.terminal.leave();
    this.#terminal = "cooked";
    try {
      const child = await this.#host.spawn(run.command, run.args, {
        cwd: this.#host.cwd,
        detached: false,
        stdio: "inherit",
      });
      await child.exited;
    } catch {
      // An editor that can't start changes nothing.
    } finally {
      this.#push(() => {
        this.#editing = false;
        if (this.#end === null) this.#show(this.#view);
        this.#loop?.invalidate(this.#now());
      });
    }
  }

  // ---------------------------------------------------------------- the log

  /** Transitions, for the log views: each waits for its reads (§5). */
  #transitions(list: readonly Transition[], quiet: boolean): void {
    if (this.#view === "screen" || (quiet && this.#view === "log")) return;
    const until = this.#now() + READ_WAIT_MS;
    for (const tr of list) {
      const read = readFor(tr);
      const pending: Pending = { tr, reads: {}, done: read === null, until };
      this.#log.push(pending);
      if (read === null) continue;
      const { client } = this.#o;
      const work: () => Promise<Reads> =
        read.kind === "event"
          ? () =>
              client.event(read.id, READ).then((detail): Reads => ({ detail }))
          : () =>
              client.appCheck(read.app, READ).then((check): Reads => ({
                findings: breaking(check.report.findings),
              }));
      this.#read(pending, work);
    }
  }

  /** At most READS_AT_ONCE reads at a time; the rest wait their turn. */
  #read(pending: Pending, work: () => Promise<Reads>): void {
    const start = (): void => {
      this.#reading++;
      void work()
        .catch((): Reads => ({}))
        .then((reads) => {
          this.#push(() => {
            pending.reads = reads;
            pending.done = true;
            this.#reading--;
            this.#queued.shift()?.();
          });
        });
    };
    if (this.#reading < READS_AT_ONCE) start();
    else this.#queued.push(start);
  }

  /** Prints the lines that are ready, in order; all of them when ending. */
  #printLog(all: boolean): void {
    const now = this.#now();
    for (;;) {
      const head = this.#log[0];
      if (head === undefined || !(all || head.done || now >= head.until))
        return;
      this.#log.shift();
      this.#print(head.tr, head.reads);
    }
  }

  #print(tr: Transition, reads: Reads): void {
    const { ui } = this.#host;
    if (this.#view === "json")
      for (const record of recordsOf(tr, reads)) ui.record(record);
    else
      for (const line of linesOf(tr, reads, this.#o.look.clock))
        ui.logLine(line);
  }

  // ----------------------------------------------------------- the terminal

  /** Paints the screen when a frame is due: only the cells that changed. */
  #paint(): void {
    if (this.#view !== "screen" || this.#editing || this.#loop === null) return;
    const out = this.#loop.paint(this.#state, this.#now());
    if (out === null || out === "") return;
    this.#host.terminal.write(out);
    const { grid } = this.#loop;
    if (grid !== null) this.#o.painted?.(grid);
  }

  /** Puts the terminal in the view's state: the screen, or raw for keys. */
  #show(view: View): void {
    const { terminal } = this.#host;
    if (view === "screen") {
      terminal.enter();
      this.#terminal = "screen";
      const size = terminal.size();
      if (this.#loop === null) this.#loop = new ScreenLoop(this.#o.look, size);
      else this.#loop.resize(size, this.#now());
      this.#loop.changed(this.#now());
    } else if (terminal.isTTY.stdin && this.#terminal !== "raw") {
      // The log keeps its keys: q twice and Ctrl-C (ADR-0036 §8).
      terminal.raw(true);
      this.#terminal = "raw";
    }
  }

  #close(): void {
    this.#stream?.abort();
    this.#watcher?.close();
    for (const stop of this.#stops) stop();
    const { terminal } = this.#host;
    if (this.#terminal === "screen") terminal.leave();
    else if (this.#terminal === "raw") terminal.raw(false);
    this.#terminal = "cooked";
  }

  #keys(bytes: Uint8Array | string): void {
    if (this.#editing) return;
    for (const key of this.#decoder.feed(bytes, this.#now())) this.#key(key);
  }

  /** A key: the screen takes every one, a log only q and Ctrl-C (§11). */
  #key(key: Key): void {
    if (this.#view === "screen" && this.#loop !== null)
      this.#send({ type: "key", key, view: this.#loop.view });
    else if (key.name === "ctrlC" || (key.name === "text" && key.text === "q"))
      this.#send({ type: "key", key, view: NO_VIEW });
  }

  /**
   * Below 100 × 24 the screen closes for a log, after one line; a log that
   * started for a small terminal opens it again once the terminal has been
   * big enough for 300 ms (spec §1, §11).
   */
  #resized(): void {
    const size = this.#host.terminal.size();
    const fits = size.columns >= MIN_SIZE.columns && size.rows >= MIN_SIZE.rows;
    if (this.#view === "screen") {
      if (fits) {
        this.#loop?.resize(size, this.#now());
        return;
      }
      this.#host.terminal.leave();
      this.#terminal = "cooked";
      this.#view = "log";
      this.#show("log");
      const said = tooSmall(size.columns, size.rows);
      this.#host.ui.line(said.symbol, said.subject, said.detail);
      return;
    }
    if (this.#view === "log" && this.#o.canGrow)
      this.#growAt = fits ? this.#now() + GROW_MS : null;
  }

  #grow(): void {
    const size = this.#host.terminal.size();
    if (size.columns < MIN_SIZE.columns || size.rows < MIN_SIZE.rows) return;
    this.#printLog(true);
    this.#view = "screen";
    this.#show("screen");
  }

  // ------------------------------------------------- the stream and the hub

  /** GET /api/v1/stream until it ends: then the reconnect. */
  #startStream(): void {
    const abort = new AbortController();
    this.#stream = abort;
    void (async () => {
      try {
        const events = await this.#o.client.stream(abort.signal, {
          timeout: TIMEOUTS.stream,
        });
        for await (const event of events)
          this.#push(() => {
            this.#send({ type: "stream", event });
          });
      } catch {
        // It broke off: the reconnect finds out why.
      }
      if (!abort.signal.aborted && !this.#host.signal.aborted)
        this.#push(() => {
          this.#lost();
        });
    })();
  }

  /** ↻ reconnecting, then GET /api/v1/hub a second apart (ADR-0036 §3). */
  #lost(): void {
    this.#send({ type: "stream-lost" });
    this.#hubFailures = 0;
    this.#at(this.#now() + HUB_READ_GAP_MS, () => {
      this.#readHub();
    });
  }

  #readHub(): void {
    this.#o.client.hubInfo({ timeout: TIMEOUTS.localProbe }).then(
      () => {
        this.#push(() => {
          this.#startStream();
        });
      },
      () => {
        this.#push(() => {
          this.#hubFailures++;
          if (this.#hubFailures >= HUB_READS) this.#stopped(null);
          else
            this.#at(this.#now() + HUB_READ_GAP_MS, () => {
              this.#readHub();
            });
        });
      },
    );
  }

  /** The hub this session owns exited: why is its last error (spec §2). */
  #hubExited(log: string): void {
    void readLoggedError(log)
      .catch(() => undefined)
      .then((logged) => {
        this.#push(() => {
          this.#stopped(
            logged === undefined
              ? null
              : logged.error === undefined
                ? logged.msg
                : `${logged.msg}: ${logged.error}`,
          );
        });
      });
  }

  #stopped(why: string | null): void {
    this.#end ??= {
      kind: "stopped",
      error: new DevHubStoppedError(this.#o.hub, this.#o.startedIn, why),
    };
  }

  // ------------------------------------------------------------ the watcher

  /**
   * Watches rules/, or the folder until rules/ appears (ADR-0036 §7). Each
   * change asks the model for an apply, which waits 300 ms for the last.
   */
  #watchRules(): void {
    const { folder } = this.#o;
    const { watch, cwd } = this.#host;
    try {
      if (existsSync(folder.path)) {
        this.#watcher = watch(folder.path, { recursive: true }, () => {
          this.#push(() => {
            this.#send({ type: "rules-saved" });
          });
        });
        return;
      }
      this.#watcher = watch(cwd, { recursive: false }, (file) => {
        if (file !== null && file !== RULES_FOLDER) return;
        this.#push(() => {
          if (!existsSync(folder.path)) return;
          this.#watcher?.close();
          this.#watchRules();
          this.#send({ type: "rules-saved" });
        });
      });
    } catch {
      // A folder that can't be watched: rules load at start only.
      this.#watcher = null;
    }
  }
}

/** The findings a version breaks rules with. */
function breaking(findings: readonly CompatFinding[]): CompatFinding[] {
  return findings.filter((f) => f.effect === "breaking");
}

/** The hub's problem in words, for a toast or a pane. */
function problemOf(error: unknown): string {
  if (error instanceof CliError) {
    const problem = error.details["problem"];
    if (
      typeof problem === "object" &&
      problem !== null &&
      !Array.isArray(problem) &&
      typeof (problem as { detail?: unknown }).detail === "string"
    )
      return (problem as { detail: string }).detail;
    return plainText(error.why ?? error.title);
  }
  return error instanceof Error ? error.message : String(error);
}
