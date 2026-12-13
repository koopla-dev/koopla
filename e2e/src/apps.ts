// The example apps as the tests run them: where each serves the hub's
// calls, pairing one, and starting one and waiting until it answers.
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Child } from "./child.ts";
import { koopla, type CliRun } from "./cli.ts";
import { childEnv } from "./env.ts";
import type { Hub } from "./hub.ts";
import { examples } from "./paths.ts";
import type { Run } from "./run.ts";
import { until } from "./wait.ts";

export const apps = ["invoicer", "shop"] as const;
export type AppName = (typeof apps)[number];

/** Where each app serves the hub's calls (ADR-0011 §5). */
export const kooplaPath: Record<AppName, string> = {
  invoicer: "/koopla",
  shop: "/api/koopla",
};

/** What answers 200 once each app is ready. */
const readyPath: Record<AppName, string> = {
  invoicer: "/invoices",
  shop: "/",
};

const appStartMs = 30_000;

/** An invoice, as the invoicer's GET /invoices lists it. */
export interface Invoice {
  id: string;
  status: string;
  billTo: string;
  amount: number;
  currency?: string;
}

export interface Paired {
  readonly pair: CliRun;
  /** The app token koopla pair wrote to .env.local, or "" without one. */
  readonly token: string;
}

/**
 * Pairs an app with koopla pair, on a copy of its koopla.json in the run's
 * folder, so pair writes .env.local and .gitignore there and never in the
 * repo (ADR-0018 §4). folder is its folder in examples/, when it isn't the
 * app's name, as for invoicer-py.
 */
export async function pairApp(
  run: Run,
  hub: Hub,
  app: AppName,
  base: string,
  code: string,
  folder: string = app,
): Promise<Paired> {
  const copy = join(run.dir, folder);
  await mkdir(copy);
  await copyFile(
    join(examples, folder, "koopla.json"),
    join(copy, "koopla.json"),
  );
  const pair = run.cli(
    await koopla(["pair", "--hub", hub.url, "--code", code], {
      cwd: copy,
      env: { KOOPLA_APP_URL: `${base}${kooplaPath[app]}` },
    }),
  );
  const env = parseEnv(
    await readFile(join(copy, ".env.local"), "utf8").catch(() => ""),
  );
  return { pair, token: env["KOOPLA_TOKEN"] ?? "" };
}

export interface StartApp {
  readonly app: AppName;
  /** The folder it runs in, which holds its koopla.json. */
  readonly cwd: string;
  /** The command and its arguments, such as pnpm start. */
  readonly command: readonly [string, ...string[]];
  /** Where it listens, as http://127.0.0.1:<port>. */
  readonly base: string;
  readonly hub: Hub;
  readonly token: string;
}

/** Starts an app, connected to the hub with its token. */
export function startApp(s: StartApp): Child {
  const [command, ...args] = s.command;
  return Child.start(s.app, command, args, {
    cwd: s.cwd,
    env: childEnv({
      PORT: new URL(s.base).port,
      KOOPLA_HUB: s.hub.url,
      KOOPLA_TOKEN: s.token,
      KOOPLA_APP_URL: `${s.base}${kooplaPath[s.app]}`,
    }),
  });
}

/** Waits until the app answers its ready path with 200. */
export async function untilReady(
  app: AppName,
  base: string,
  child: Child,
): Promise<number> {
  return until(
    `start the ${app}`,
    appStartMs,
    async () => {
      const res = await fetch(`${base}${readyPath[app]}`);
      await res.body?.cancel();
      return res.status === 200
        ? { done: true, value: res.status }
        : {
            done: false,
            seen: `GET ${readyPath[app]}: ${String(res.status)}`,
          };
    },
    [child],
  );
}

/** The invoicer's invoices, newest first. */
export async function invoices(base: string): Promise<Invoice[]> {
  const res = await fetch(`${base}/invoices`);
  return ((await res.json()) as { invoices: Invoice[] }).invoices;
}
