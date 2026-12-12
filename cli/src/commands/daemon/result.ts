// The --json result of daemon start, stop and status: one shape for all
// three (ADR-0032 §6), snake_case as in PairResult.
import type { LocalHub } from "@koopla/spec/types";
import type { AutostartKind } from "../../daemon/index.js";
import type { Result } from "../../router/index.js";
import { DAEMON_URL, type Machine } from "./machine.js";

/** What the command changed; null for status. */
export type Change = "started" | "restarted" | "stopped" | "unchanged";

/** The --json result. Public API from v0.2. */
export type DaemonResult = Result & {
  readonly running: boolean;
  readonly change: Change | null;
  readonly url: string | null;
  readonly pid: number | null;
  readonly version: string | null;
  readonly started_at: string | null;
  readonly home: string;
  readonly log: string;
  /** The file's path: the token itself is never printed. */
  readonly operator_token: string;
  readonly autostart: {
    readonly kind: AutostartKind | null;
    readonly entry: string | null;
    readonly installed: boolean;
    readonly binary: string | null;
  };
  readonly dashboard: string | null;
};

export function daemonResult(
  machine: Machine,
  facts: {
    readonly change: Change | null;
    /** hub.json, when the daemon runs. */
    readonly running: LocalHub | undefined;
    readonly installed: boolean;
    readonly binary: string | undefined;
  },
): DaemonResult {
  const { running } = facts;
  const { autostart, home } = machine;
  return {
    running: running !== undefined,
    change: facts.change,
    url: running === undefined ? null : DAEMON_URL,
    pid: running?.pid ?? null,
    version: running?.version ?? null,
    started_at: running?.startedAt ?? null,
    home: home.dir,
    log: home.log,
    operator_token: home.operatorToken,
    autostart: {
      kind: autostart?.kind ?? null,
      entry: autostart?.entry ?? null,
      installed: facts.installed,
      binary: facts.binary ?? null,
    },
    dashboard: running === undefined ? null : DAEMON_URL,
  };
}
