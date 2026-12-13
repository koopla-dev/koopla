// koopla dev as the tests and dev-load run it (ADR-0033 §13): runnable
// copies of the example apps in the run's folder, the dev hub's files in a
// session's Koopla home, and a koopla dev --json session read as its JSON
// Lines records.
import { cp, mkdir, readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { LocalHub } from "@koopla/spec/types";
import { Child } from "./child.ts";
import { childEnv } from "./env.ts";
import { examples, hubBinary, kooplaBin } from "./paths.ts";
import { until } from "./wait.ts";
import type { AppName } from "./apps.ts";

/** What each app's copy needs to run with pnpm start, beside node_modules. */
const runFiles: Record<AppName, readonly string[]> = {
  shop: [
    ".gitignore",
    ".next",
    "app",
    "src",
    "instrumentation.ts",
    "next.config.ts",
    "package.json",
    "tsconfig.json",
    "koopla.json",
  ],
  invoicer: [
    ".gitignore",
    "src",
    "package.json",
    "tsconfig.json",
    "koopla.json",
  ],
};

/**
 * Copies an example app into dir, runnable with pnpm start on the
 * example's node_modules, so koopla dev writes .env.local there and never
 * in the repo (e2e/AGENTS.md). The shop's copy needs its build: make e2e
 * builds it.
 */
export async function copyApp(app: AppName, dir: string): Promise<void> {
  const from = join(examples, app);
  await mkdir(dir, { recursive: true });
  for (const file of runFiles[app]) {
    await cp(join(from, file), join(dir, file), { recursive: true });
  }
  await symlink(join(from, "node_modules"), join(dir, "node_modules"));
}

/** The environment koopla dev runs in: its own Koopla home and the built hub. */
export function devEnv(home: string): Record<string, string> {
  return { KOOPLA_HOME: home, KOOPLA_HUB_BIN: hubBinary };
}

/** <Koopla home>/dev-hub.json, the pointer to the running dev hub (ADR-0033 §3). */
export interface DevHubPointer {
  readonly pid: number;
  /** The session dir: the hub's --home. */
  readonly home: string;
  readonly startedIn: string;
}

export function pointerFile(home: string): string {
  return join(home, "dev-hub.json");
}

export async function readPointer(home: string): Promise<DevHubPointer> {
  return JSON.parse(await readFile(pointerFile(home), "utf8")) as DevHubPointer;
}

/** The dev hub's operator token, in its session dir. Never printed. */
export async function operatorTokenIn(session: string): Promise<string> {
  return (await readFile(join(session, "operator-token"), "utf8")).trim();
}

/** A koopla dev --json record: type and at first (ADR-0033 §11). */
export interface DevRecord {
  readonly type: string;
  readonly at: string;
  readonly [field: string]: unknown;
}

/** koopla dev --json in a folder, until it is interrupted. */
export class DevSession {
  private constructor(readonly child: Child) {}

  static start(name: string, cwd: string, home: string): DevSession {
    return new DevSession(
      Child.start(name, process.execPath, [kooplaBin, "dev", "--json"], {
        cwd,
        env: childEnv(devEnv(home)),
      }),
    );
  }

  /** Every record so far, in order. Other lines are ignored. */
  records(): DevRecord[] {
    const records: DevRecord[] = [];
    for (const line of this.child.output().split("\n")) {
      if (!line.startsWith("{")) continue;
      try {
        const value = JSON.parse(line) as Partial<DevRecord>;
        if (typeof value.type === "string") records.push(value as DevRecord);
      } catch {
        // Not a record.
      }
    }
    return records;
  }

  /** Waits for the first record that matches, past or future. */
  async next(
    step: string,
    timeoutMs: number,
    match: (record: DevRecord) => boolean,
    watched: readonly Child[] = [],
  ): Promise<DevRecord> {
    return until(
      step,
      timeoutMs,
      () => {
        const records = this.records();
        const found = records.find(match);
        return Promise.resolve(
          found === undefined
            ? {
                done: false,
                seen: `${String(records.length)} records, the last ${JSON.stringify(records.at(-1) ?? null)}`,
              }
            : { done: true, value: found },
        );
      },
      [this.child, ...watched],
    );
  }
}

/** The dev hub's URL and operator token, read from its session dir. */
export interface DevHubAccess {
  readonly url: string;
  readonly token: string;
}

/** Reads <session>/hub.json's url and the operator token. */
export async function accessOf(session: string): Promise<DevHubAccess> {
  const { url } = JSON.parse(
    await readFile(join(session, "hub.json"), "utf8"),
  ) as LocalHub;
  return { url, token: await operatorTokenIn(session) };
}

/** Calls the dev hub's API as its operator, and fails unless it's a 2xx. */
export async function devApi<T>(
  hub: DevHubAccess,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${hub.url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${hub.token}`,
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    throw new Error(
      `${method} ${path}: ${String(res.status)} ${await res.text()}`,
    );
  }
  return (await res.json()) as T;
}
