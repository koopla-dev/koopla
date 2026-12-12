// Transitions as JSON Lines records (ADR-0033 §11, spec cli-dev §13.3):
// the same facts as the log's lines, with the hub's enumerations.
import type { JsonObject } from "../../../kit/index.js";
import { runAttempts } from "../copy.js";
import type { RuleFileInfo, Transition } from "../model/index.js";
import type {
  AppRecord,
  DevRecord,
  EventRef,
  RulesProblem,
  StartedRecord,
  StoppedRecord,
} from "../records.js";
import { deliveryProblems, lastAttempt, type Reads } from "./reads.js";

/** RFC 3339 in UTC with milliseconds. */
export const iso = (ms: number): string => new Date(ms).toISOString();

const refOf = (e: { id: string; app: string; event: string }): EventRef => ({
  id: e.id,
  app: e.app,
  name: e.event,
});

function rulesProblems(files: readonly RuleFileInfo[]): RulesProblem[] {
  return files.flatMap((f) =>
    f.problems.map((p) => ({
      file: f.path,
      line: p.line,
      column: p.column,
      code: p.code,
      at: p.at,
      message: p.message,
    })),
  );
}

/** The records a transition writes: none for a received event. */
export function recordsOf(tr: Transition, reads: Reads): DevRecord[] {
  const at = iso(tr.at);
  switch (tr.kind) {
    case "received":
      return [];
    case "delivered":
    case "failed":
    case "retrying": {
      const d = tr.delivery;
      const attempt =
        tr.kind === "retrying"
          ? tr.attempt
          : tr.kind === "delivered"
            ? (d.last?.attempt ?? d.attempts) - (d.replay?.base ?? 0)
            : runAttempts(d);
      const full = lastAttempt(reads, d.call, d.last?.attempt);
      return [
        {
          type: "delivery",
          at,
          event: refOf(tr.event),
          action: { app: d.app, name: d.action },
          rule: d.rule,
          status: tr.kind,
          outcome: d.last?.outcome ?? null,
          reason: d.reason ?? null,
          attempt,
          max_attempts: d.maxAttempts,
          duration_ms: full?.durationMs ?? d.last?.durationMs ?? null,
          due_at:
            tr.kind === "retrying" && d.state === "pending"
              ? (d.dueAt ?? null)
              : null,
          replay: d.replay?.id ?? null,
          problems:
            tr.kind === "failed"
              ? deliveryProblems(reads, d.call, d.last?.attempt)
              : [],
        },
      ];
    }
    case "not-routed":
      return [
        {
          type: "event",
          at,
          event: refOf(tr.event),
          routed: false,
          why: tr.why,
          problems: tr.why === "contract" ? (reads.detail?.problems ?? []) : [],
        },
      ];
    case "app-connected":
    case "app-offline":
    case "app-back": {
      const record: AppRecord = {
        type: "app",
        at,
        id: tr.app.app,
        status: tr.kind === "app-offline" ? "offline" : "online",
        version: tr.app.current.version,
        held: tr.kind === "app-connected" ? 0 : tr.held,
      };
      return [record];
    }
    case "published":
      // A compatible version too, as the log prints it: no breaks.
      return [
        {
          type: "contract",
          at,
          app: tr.app.app,
          version: tr.app.current.version,
          breaks:
            tr.breaks.length === 0
              ? []
              : (reads.findings ?? []).filter((f) => f.effect === "breaking"),
          paused: tr.paused,
        },
      ];
    case "rules-applied":
      return [
        {
          type: "rules",
          at,
          applied: true,
          files: tr.files,
          changed: tr.changed,
          added: tr.added,
          removed: tr.removed,
          problems: [],
        },
      ];
    case "rules-refused":
      return [
        {
          type: "rules",
          at,
          applied: false,
          files: tr.files.map((f) => f.path),
          changed: [],
          added: [],
          removed: [],
          problems: rulesProblems(tr.files),
        },
      ];
  }
}

/** The first record (§13.3). */
export function startedRecord(
  at: number,
  facts: Omit<StartedRecord, "type" | "at">,
): StartedRecord {
  return { type: "started", at: iso(at), ...facts };
}

/** The last record of a session that ended as asked. */
export function stoppedRecord(
  at: number,
  facts: {
    readonly events: number | null;
    readonly failed: number | null;
    readonly durationMs: number;
    readonly warnings: readonly JsonObject[];
    readonly next: readonly string[];
  },
): StoppedRecord {
  return {
    type: "stopped",
    at: iso(at),
    ok: true,
    events: facts.events,
    failed: facts.failed,
    duration_ms: facts.durationMs,
    warnings: facts.warnings,
    next: facts.next,
  };
}

/** The last record of a session that ended with an error (ADR-0006 §6). */
export function failedRecord(at: number, error: JsonObject): StoppedRecord {
  return { type: "stopped", at: iso(at), ok: false, error };
}
