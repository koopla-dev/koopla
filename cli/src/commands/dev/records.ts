// koopla dev --json: one JSON object per line (ADR-0036 §11, spec cli-dev
// §13.3). Every record starts with type, then at (RFC 3339 with
// milliseconds: the hub's time when it has one, else the CLI's). Names are
// snake_case (ADR-0006 §6); enumerations are the hub's own types. Public
// from here on, like every Result.
import type {
  App,
  CallOutcome,
  CheckProblem,
  CompatFinding,
  DeliverySummary,
} from "@koopla/spec/types";
import type { JsonObject } from "../../kit/index.js";

/** An event as records name it. */
export interface EventRef {
  readonly id: string;
  readonly app: string;
  /** The event's name, without the app id. */
  readonly name: string;
}

export interface StartedRecord {
  readonly type: "started";
  readonly at: string;
  /** The hub's URL. */
  readonly hub: string;
  readonly joined: boolean;
  /** The app this session paired, or null. */
  readonly paired: string | null;
  /** Active rules after loading. */
  readonly rules: number;
  readonly warnings: readonly {
    readonly code: string;
    readonly message: string;
  }[];
}

export interface DeliveryRecord {
  readonly type: "delivery";
  readonly at: string;
  readonly event: EventRef;
  readonly action: { readonly app: string; readonly name: string };
  readonly rule: string;
  readonly status: "delivered" | "retrying" | "failed";
  readonly outcome: CallOutcome | null;
  readonly reason: NonNullable<DeliverySummary["reason"]> | null;
  /** The attempt of the run (attempts − replay.base). */
  readonly attempt: number;
  readonly max_attempts: number;
  readonly duration_ms: number | null;
  /** When retrying, when the next attempt is due. */
  readonly due_at: string | null;
  /** The replay this call ran in, or null. */
  readonly replay: string | null;
  readonly problems: readonly CheckProblem[];
}

export interface EventRecord {
  readonly type: "event";
  readonly at: string;
  readonly event: EventRef;
  readonly routed: false;
  readonly why: "no_rule" | "contract";
  readonly problems: readonly CheckProblem[];
}

export interface AppRecord {
  readonly type: "app";
  readonly at: string;
  readonly id: string;
  readonly status: App["presence"]["status"];
  readonly version: string;
  /** Calls waiting for it. */
  readonly held: number;
}

export interface ContractRecord {
  readonly type: "contract";
  readonly at: string;
  readonly app: string;
  readonly version: string;
  /** Its breaking findings. */
  readonly breaks: readonly CompatFinding[];
  /** The rules it paused. */
  readonly paused: readonly string[];
}

/** A problem in a rule file, located. */
export interface RulesProblem {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly code: string;
  readonly at: string;
  readonly message: string;
}

export interface RulesRecord {
  readonly type: "rules";
  readonly at: string;
  readonly applied: boolean;
  /** Relative to the folder. */
  readonly files: readonly string[];
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly problems: readonly RulesProblem[];
}

export type StoppedRecord =
  | {
      readonly type: "stopped";
      readonly at: string;
      readonly ok: true;
      /** Events in the session, or null for a session that joined. */
      readonly events: number | null;
      readonly failed: number | null;
      readonly duration_ms: number;
      readonly warnings: readonly JsonObject[];
      readonly next: readonly string[];
    }
  | {
      readonly type: "stopped";
      readonly at: string;
      readonly ok: false;
      readonly error: JsonObject;
    };

export type DevRecord =
  | StartedRecord
  | DeliveryRecord
  | EventRecord
  | AppRecord
  | ContractRecord
  | RulesRecord
  | StoppedRecord;
