// The recorded run for koopla dev at 50 events a second (ADR-0036 §13,
// spec cli-dev §17). Not a test, and not in CI: `make dev-load` runs it.
//
// koopla dev runs full screen in a copy of the shop, at 160 × 44 under a
// pseudo-terminal from script(1); a second koopla dev --json in a copy of
// the invoicer joins its hub; both apps run; and a publisher sends the
// shop's order.paid at 50 events a second for 60 seconds, each delivered to
// the invoicer by the example rule. It counts the frames by their
// synchronized-output markers, sends keys while the load runs and after it,
// times each key to the next frame, and writes the report and a screenshot
// of the final screen, drawn in the tokens' terminal colours, to --out
// (e2e/.out by default, which git ignores).
//
//   node --experimental-transform-types e2e/scripts/dev-load.ts \
//     [--out <dir>] [--seconds 60] [--rate 50]
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import type { RuleSet } from "@koopla/spec/types";
import { untilReady, type AppName } from "../src/apps.ts";
import { Child } from "../src/child.ts";
import {
  accessOf,
  copyApp,
  devApi,
  devEnv,
  DevSession,
  readPointer,
  type DevHubAccess,
} from "../src/dev.ts";
import { childEnv } from "../src/env.ts";
import { examples, kooplaBin, root } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";
import { paletteOf, Screen, svgOf } from "./terminal.ts";

const COLUMNS = 160;
const ROWS = 44;
/** What the kit writes at the start of every frame (paint.ts). */
const SYNC_START = "\u001b[?2026h";
const RULE = "invoice-on-order";

// Every key changes the screen from where the one before left it, so each
// paints: a key that changes nothing paints nothing, and would be timed to
// the next frame the stream or the clock happens to cause.
/** Keys while the load runs, one every 4 s, from Apps with the shop selected. */
const LOAD_KEYS = [
  "2",
  "j",
  "j",
  "g",
  "3",
  "1",
  "j",
  "p",
  "p",
  "?",
  "?",
  "2",
  "G",
  "g",
];
/** Back to Apps with the first app selected, untimed, before the idle keys. */
const RESET_KEYS = ["1", "k"];
/** Keys on a quiet stream, timed too. */
const IDLE_KEYS = ["2", "j", "g", "3", "1", "j", "p", "p"];
const KEY_GAP_MS = 4000;
const IDLE_KEY_GAP_MS = 1500;
/** The spec's bar for a key: painted within 100 ms (§4). */
const KEY_BUDGET_MS = 100;

const startMs = 30_000;

const { values } = parseArgs({
  options: {
    out: { type: "string", default: join(root, "e2e/.out") },
    seconds: { type: "string", default: "60" },
    rate: { type: "string", default: "50" },
  },
});
const outDir = resolve(values.out);
const seconds = Number(values.seconds);
const rate = Number(values.rate);

/** The keys of one phase: how many, and the time to the next frame. */
interface KeySummary {
  keys: number;
  unanswered: number;
  max_ms: number | null;
  p95_ms: number | null;
  over_budget: number;
}

/** What dev-load.json holds. */
interface Report {
  size: string;
  /** The terminal's TERM and LANG. */
  env: { TERM: string | undefined; LANG: string | undefined };
  load: {
    rate_per_s: number;
    seconds: number;
    published: number;
    refused: number;
    published_in_ms: number;
  };
  deliveries: { delivered: number; retrying: number; failed: number };
  frames: {
    total: number;
    during_load: number;
    max_per_second_during_load: number;
    max_per_second_overall: number;
  };
  keys: Record<"load" | "idle", KeySummary> & {
    each: readonly KeyTiming[];
  };
  stop_line: string | null;
  /**
   * How late this script's own event loop ran during the load: a frame's
   * arrival is timed up to this late.
   */
  measuring_loop_delay_ms: { p99: number; max: number };
  /** How long the machine slept during the run: over 1 s, the numbers don't hold. */
  slept_ms: number;
  screenshot: { svg: string; png: string | null };
}

/** Any CSI sequence, to read the stop line as text. */
// eslint-disable-next-line no-control-regex -- matching escape sequences is the point
const CSI = /\u001b\[[0-9;?]*[A-Za-z]/gu;

/** A variable's value, or undefined when it is unset or empty. */
const set = (value: string | undefined): string | undefined =>
  value === undefined || value === "" ? undefined : value;

/** A frame: when its first byte reached us, in ms since the run began. */
type Frame = number;

interface KeyTiming {
  readonly key: string;
  readonly phase: "load" | "idle";
  /** From writing the key to the next frame's start, or null with no frame. */
  readonly ms: number | null;
}

/**
 * koopla dev in a pseudo-terminal of 160 × 44: script(1) gives it one, and
 * stty sizes it before koopla starts. script needs its stdin to be a pipe
 * or a file, not Node's socket, so cat sits between them.
 */
class Pty {
  readonly frames: Frame[] = [];
  readonly screen = new Screen(COLUMNS, ROWS);
  private output = "";
  private readonly decoder = new StringDecoder("utf8");
  private readonly proc;
  readonly began = performance.now();

  constructor(cwd: string, env: NodeJS.ProcessEnv, command: readonly string[]) {
    const quote = (part: string): string =>
      `'${part.replaceAll("'", "'\\''")}'`;
    const inner = `stty cols ${String(COLUMNS)} rows ${String(ROWS)}; exec ${command.map(quote).join(" ")}`;
    // macOS's script takes the command as arguments, util-linux's as one -c.
    const script =
      process.platform === "darwin"
        ? `cat | script -q /dev/null sh -c ${quote(inner)}`
        : `cat | script -q -e -c ${quote(inner)} /dev/null`;
    this.proc = spawn("sh", ["-c", script], {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.on("data", (chunk: Buffer) => {
      const at = performance.now() - this.began;
      const text = this.decoder.write(chunk);
      // A marker may straddle two chunks: look in the end of the last one too.
      const from = Math.max(0, this.output.length - SYNC_START.length + 1);
      this.output += text;
      let found = this.output.indexOf(SYNC_START, from);
      while (found !== -1) {
        this.frames.push(at);
        found = this.output.indexOf(SYNC_START, found + 1);
      }
      this.screen.write(text);
    });
    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.output += chunk.toString("utf8");
    });
  }

  get now(): number {
    return performance.now() - this.began;
  }

  get exited(): boolean {
    return this.proc.exitCode !== null || this.proc.signalCode !== null;
  }

  /** Writes a key, and returns when it was written. */
  key(key: string): number {
    this.proc.stdin.write(key);
    return this.now;
  }

  /** Everything after the screen was left: the stop line and the hint. */
  after(): string {
    const left = this.output.lastIndexOf("\u001b[?1049l");
    return left === -1 ? "" : this.output.slice(left);
  }

  tail(): string {
    return this.output.slice(-4000);
  }

  /** Quits with q twice, then ends cat; kills the group if it hangs. */
  async quit(): Promise<void> {
    if (this.exited) return;
    const exit = once(this.proc, "exit");
    this.key("q");
    await sleep(300);
    this.key("q");
    const quit = await Promise.race([
      exit.then(() => true),
      sleep(30_000, false),
    ]);
    this.proc.stdin.end();
    if (!quit) {
      try {
        process.kill(-(this.proc.pid ?? 0), "SIGKILL");
      } catch {
        // Already gone.
      }
      await exit;
    }
  }
}

/** The most frames in any 1-second window. */
function maxPerSecond(
  frames: readonly Frame[],
  from: number,
  to: number,
): number {
  const inside = frames.filter((t) => t >= from && t <= to);
  let most = 0;
  let start = 0;
  for (let end = 0; end < inside.length; end++) {
    while ((inside[end] ?? 0) - (inside[start] ?? 0) >= 1000) start += 1;
    most = Math.max(most, end - start + 1);
  }
  return most;
}

/** Nearest-rank percentile. */
function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? null;
}

async function keyTiming(
  pty: Pty,
  key: string,
  phase: KeyTiming["phase"],
): Promise<KeyTiming> {
  const at = pty.key(key);
  const frame = await until(
    `a frame after ${JSON.stringify(key)}`,
    2000,
    () => {
      const next = pty.frames.find((t) => t >= at);
      return Promise.resolve(
        next === undefined
          ? { done: false, seen: "no frame yet" }
          : { done: true, value: next },
      );
    },
  ).catch(() => null);
  return { key, phase, ms: frame === null ? null : frame - at };
}

/** The shop's order.paid, as the shop publishes it. */
function payload(i: number): unknown {
  return {
    order: { id: `ord_load_${String(i)}` },
    customer: { email: `buyer${String(i % 50)}@example.com` },
    total: 10 + (i % 90),
    currency: "EUR",
  };
}

/** What the publisher's thread is given and gives back. */
interface PublisherJob {
  readonly hub: DevHubAccess;
  readonly seconds: number;
  readonly rate: number;
}
interface Published {
  readonly sent: number;
  readonly failed: number;
  readonly ms: number;
}

/**
 * order.paid at rate a second for seconds, on a fixed schedule, in a
 * thread of its own: the main thread times frames, and the publisher's
 * work must not delay when it sees them.
 */
function publish(hub: DevHubAccess): Promise<Published> {
  const job: PublisherJob = { hub, seconds, rate };
  const worker = new Worker(new URL(import.meta.url), { workerData: job });
  return new Promise((resolve, reject) => {
    worker.once("message", (published: Published) => {
      resolve(published);
    });
    worker.once("error", reject);
  });
}

/** The publisher thread's loop. */
async function publisher(job: PublisherJob): Promise<Published> {
  const total = Math.round(job.seconds * job.rate);
  const gap = 1000 / job.rate;
  const began = performance.now();
  const pending: Promise<void>[] = [];
  let failed = 0;
  for (let i = 0; i < total; i++) {
    const due = began + i * gap - performance.now();
    if (due > 0) await sleep(due);
    pending.push(
      devApi(job.hub, "POST", "/api/v1/apps/shop/events", {
        event: "order.paid",
        payload: payload(i),
      }).then(
        () => undefined,
        () => {
          failed += 1;
        },
      ),
    );
  }
  await Promise.all(pending);
  return { sent: total, failed, ms: performance.now() - began };
}

/** The SVG as a PNG, with Chrome when there is one: best effort. */
function pngOf(svg: string, png: string): boolean {
  const chrome =
    process.env["CHROME"] ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(chrome)) return false;
  const size = /width="(\d+)" height="(\d+)"/u.exec(readFileSync(svg, "utf8"));
  if (size === null) return false;
  const shot = spawnSync(
    chrome,
    [
      "--headless",
      "--disable-gpu",
      "--hide-scrollbars",
      `--screenshot=${png}`,
      `--window-size=${size[1] ?? "0"},${size[2] ?? "0"}`,
      `file://${svg}`,
    ],
    { stdio: "ignore", timeout: 60_000 },
  );
  return shot.status === 0 && existsSync(png);
}

async function main(): Promise<void> {
  // A Mac that sleeps stops the monotonic clock but not the wall clock:
  // the difference is how long it slept. caffeinate keeps it awake while
  // this runs, unless its lid closes.
  const wall = Date.now();
  const mono = performance.now();
  if (process.platform === "darwin") {
    spawn("caffeinate", ["-i", "-w", String(process.pid)], {
      stdio: "ignore",
    }).unref();
  }
  const run = await Run.create();
  let pty: Pty | null = null;
  let joined: DevSession | null = null;
  try {
    const home = join(run.dir, "koopla-home");
    await mkdir(home);
    const dir = {} as Record<AppName, string>;
    const base = {} as Record<AppName, string>;
    const paths: Record<AppName, string> = {
      shop: "/api/koopla",
      invoicer: "/koopla",
    };
    for (const app of ["shop", "invoicer"] as const) {
      dir[app] = join(run.dir, app);
      base[app] = `http://127.0.0.1:${String(await freePort())}`;
      await copyApp(app, dir[app]);
      await writeFile(
        join(dir[app], ".env.local"),
        `KOOPLA_APP_URL=${base[app]}${paths[app]}\n`,
      );
    }
    // The example rule, there from the start: it loads once the invoicer
    // pairs (ADR-0036 §7, "Apps arriving").
    await mkdir(join(dir.shop, "rules"));
    await writeFile(
      join(dir.shop, "rules", `${RULE}.yaml`),
      await readFile(join(examples, "rules", `${RULE}.yaml`), "utf8"),
    );

    // A terminal's environment: the user's, with what a terminal sets when
    // it isn't there (an agent's shell may have neither).
    const env = childEnv({
      ...devEnv(home),
      TERM: set(process.env["TERM"]) ?? "xterm-256color",
      LANG: set(process.env["LANG"]) ?? "en_US.UTF-8",
    });
    pty = new Pty(dir.shop, env, [process.execPath, kooplaBin, "dev"]);
    const screen = pty;
    await until("koopla dev draws its first frame", startMs, () =>
      Promise.resolve(
        screen.frames.length > 0
          ? { done: true, value: undefined }
          : screen.exited
            ? { done: true, value: undefined }
            : { done: false, seen: screen.tail() },
      ),
    );
    if (screen.frames.length === 0) {
      throw new Error(`koopla dev exited before a frame:\n${screen.tail()}`);
    }
    const hub = await accessOf((await readPointer(home)).home);

    joined = DevSession.start("dev invoicer", dir.invoicer, home);
    run.track(joined.child);
    await joined.next(
      "koopla dev joins in the invoicer",
      startMs,
      (r) => r.type === "started",
    );

    const running = {} as Record<AppName, Child>;
    for (const app of ["shop", "invoicer"] as const) {
      running[app] = run.track(
        Child.start(app, "pnpm", ["start"], {
          cwd: dir[app],
          env: childEnv({
            PORT: new URL(base[app]).port,
            NODE_ENV: "production",
          }),
        }),
      );
      await untilReady(app, base[app], running[app]);
    }
    await until("the rule loads", startMs, async () => {
      const set = await devApi<RuleSet>(hub, "GET", "/api/v1/rules");
      return set.rules.some((r) => r.rule === RULE)
        ? { done: true, value: undefined }
        : { done: false, seen: `${String(set.rules.length)} rules` };
    });

    console.log(
      `Publishing ${String(rate)} events a second for ${String(seconds)} s…`,
    );
    const delay = monitorEventLoopDelay({ resolution: 5 });
    delay.enable();
    const loadFrom = screen.now;
    const publishing = publish(hub);
    const keys: KeyTiming[] = [];
    const loadEnd = loadFrom + seconds * 1000;
    for (const key of LOAD_KEYS) {
      await sleep(KEY_GAP_MS);
      if (screen.now > loadEnd - 1000) break;
      keys.push(await keyTiming(screen, key, "load"));
    }
    const published = await publishing;
    const loadTo = screen.now;
    delay.disable();
    // Let the last deliveries land, then the keys on a quiet stream.
    await sleep(3000);
    for (const key of RESET_KEYS) {
      screen.key(key);
      await sleep(IDLE_KEY_GAP_MS);
    }
    for (const key of IDLE_KEYS) {
      await sleep(IDLE_KEY_GAP_MS);
      keys.push(await keyTiming(screen, key, "idle"));
    }
    await sleep(1500);

    // The final screen, before quitting.
    const palette = paletteOf();
    await mkdir(outDir, { recursive: true });
    const svgFile = join(outDir, `dev-${String(COLUMNS)}x${String(ROWS)}.svg`);
    const pngFile = join(outDir, `dev-${String(COLUMNS)}x${String(ROWS)}.png`);
    await writeFile(svgFile, svgOf(screen.screen, palette));
    const screenText = screen.screen.text();
    await writeFile(join(outDir, "dev-160x44.txt"), `${screenText}\n`);
    const png = pngOf(svgFile, pngFile);

    const deliveries = joined.records().filter((r) => r.type === "delivery");
    await screen.quit();
    const stopLine =
      screen
        .after()
        .split("\n")
        .map((line) => line.replace(CSI, "").trim())
        .find((line) => line.includes("Stopped the hub")) ?? null;

    const latencies = (phase: KeyTiming["phase"]) =>
      keys
        .filter((k) => k.phase === phase && k.ms !== null)
        .map((k) => k.ms ?? 0);
    const summary = (phase: KeyTiming["phase"]) => {
      const ms = latencies(phase);
      return {
        keys: keys.filter((k) => k.phase === phase).length,
        unanswered: keys.filter((k) => k.phase === phase && k.ms === null)
          .length,
        max_ms: ms.length === 0 ? null : Math.round(Math.max(...ms)),
        p95_ms:
          percentile(ms, 95) === null
            ? null
            : Math.round(percentile(ms, 95) ?? 0),
        over_budget: ms.filter((m) => m > KEY_BUDGET_MS).length,
      };
    };
    const report: Report = {
      size: `${String(COLUMNS)}x${String(ROWS)}`,
      env: { TERM: env["TERM"], LANG: env["LANG"] },
      load: {
        rate_per_s: rate,
        seconds,
        published: published.sent,
        refused: published.failed,
        published_in_ms: Math.round(published.ms),
      },
      deliveries: {
        delivered: deliveries.filter((r) => r["status"] === "delivered").length,
        retrying: deliveries.filter((r) => r["status"] === "retrying").length,
        failed: deliveries.filter((r) => r["status"] === "failed").length,
      },
      frames: {
        total: screen.frames.length,
        during_load: screen.frames.filter((t) => t >= loadFrom && t <= loadTo)
          .length,
        max_per_second_during_load: maxPerSecond(
          screen.frames,
          loadFrom,
          loadTo,
        ),
        max_per_second_overall: maxPerSecond(screen.frames, 0, Infinity),
      },
      keys: {
        load: summary("load"),
        idle: summary("idle"),
        each: keys.map((k) => ({
          ...k,
          ms: k.ms === null ? null : Math.round(k.ms),
        })),
      },
      stop_line: stopLine,
      measuring_loop_delay_ms: {
        p99: Math.round(delay.percentile(99) / 1e6),
        max: Math.round(delay.max / 1e6),
      },
      slept_ms: Math.max(
        0,
        Math.round(Date.now() - wall - (performance.now() - mono)),
      ),
      screenshot: { svg: svgFile, png: png ? pngFile : null },
    };
    await writeFile(
      join(outDir, "dev-load.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    await writeFile(join(outDir, "dev-load.md"), markdownOf(report));
    console.log(markdownOf(report));
  } catch (error) {
    console.error(run.report());
    if (pty !== null) console.error(`[koopla dev screen] ${pty.tail()}`);
    throw error;
  } finally {
    await pty?.quit();
    if (joined !== null && joined.child.exited === undefined) {
      await joined.child.interrupt();
    }
    await run.close();
  }
}

function markdownOf(report: Report): string {
  const ms = (v: number | null) => (v === null ? "n/a" : `${String(v)} ms`);
  return [
    `# koopla dev at ${String(report.load.rate_per_s)} events a second (${report.size})`,
    "",
    ...(report.slept_ms > 1000
      ? [
          `**The machine slept for ${String(Math.round(report.slept_ms / 1000))} s during this run: run it again.**`,
          "",
        ]
      : []),
    `- Published: ${String(report.load.published)} events in ${(report.load.published_in_ms / 1000).toFixed(1)} s (${String(report.load.seconds)} s planned), ${String(report.load.refused)} refused`,
    `- Deliveries the joined session saw: ${String(report.deliveries.delivered)} delivered, ${String(report.deliveries.retrying)} retrying, ${String(report.deliveries.failed)} failed`,
    `- Frames: ${String(report.frames.total)} in all, ${String(report.frames.during_load)} during the load; at most ${String(report.frames.max_per_second_during_load)} in any second of it (${String(report.frames.max_per_second_overall)} overall; the bar is 10)`,
    `- Keys under load: ${String(report.keys.load.keys)}, max ${ms(report.keys.load.max_ms)}, p95 ${ms(report.keys.load.p95_ms)}, ${String(report.keys.load.over_budget)} over 100 ms, ${String(report.keys.load.unanswered)} with no frame`,
    `- Keys idle: ${String(report.keys.idle.keys)}, max ${ms(report.keys.idle.max_ms)}, p95 ${ms(report.keys.idle.p95_ms)}, ${String(report.keys.idle.over_budget)} over 100 ms, ${String(report.keys.idle.unanswered)} with no frame`,
    `- This script's own event loop ran up to ${String(report.measuring_loop_delay_ms.max)} ms late during the load (p99 ${String(report.measuring_loop_delay_ms.p99)} ms), so a frame may be timed that much late`,
    `- Stop line: ${report.stop_line ?? "none"}`,
    `- Screenshot: ${report.screenshot.svg}${report.screenshot.png === null ? "" : `, ${report.screenshot.png}`}`,
    "",
  ].join("\n");
}

if (isMainThread) await main();
else parentPort?.postMessage(await publisher(workerData as PublisherJob));
