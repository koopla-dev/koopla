// What the model takes in and what it asks for (ADR-0033 §5). Messages come
// from the stream, the reads, the rules watcher, keys and the clock; every
// one carries the time it happened. Effects are data: session.ts runs them
// and answers with messages.
import type {
  App,
  AppCheck,
  EventDetail,
  EventSummary,
  ManifestDetail,
  Replay,
  ReplayRequest,
  ReplayStarted,
  RulePreview,
  RuleSet,
  RuleState,
} from "@koopla/spec/types";
import type { StreamEvent } from "../../../hub/index.js";
import type { Key } from "../../../kit/index.js";
import type { ReplayScope } from "../copy.js";
import type { ApplyOutcome } from "./rules.js";

/** What the screen knows that a key needs: how far a page and a scroll go. */
export interface KeyView {
  /** Rows in a page of the focused list or detail. */
  readonly page: number;
  /** How far the right pane scrolls, as last drawn. */
  readonly scrollMax: number;
}

export type MsgBody =
  /** A message from GET /api/v1/stream. */
  | { readonly type: "stream"; readonly event: StreamEvent }
  /** The stream broke off: reconnecting until a hub message arrives. */
  | { readonly type: "stream-lost" }
  | { readonly type: "apps"; readonly apps: readonly App[] }
  | {
      readonly type: "app-detail";
      readonly app: string;
      readonly manifest: ManifestDetail | null;
      readonly check: AppCheck | null;
    }
  | {
      readonly type: "rules";
      readonly set: RuleSet;
      readonly states: readonly RuleState[];
    }
  /** The newest page, newest first, after a gap, a reconnect or joining. */
  | { readonly type: "page"; readonly events: readonly EventSummary[] }
  | { readonly type: "event-detail"; readonly detail: EventDetail }
  | {
      readonly type: "event-failed";
      readonly id: string;
      readonly problem: string;
    }
  /** A rule file changed on disk. */
  | { readonly type: "rules-saved" }
  | { readonly type: "applied"; readonly outcome: ApplyOutcome }
  | { readonly type: "replay-started"; readonly started: ReplayStarted }
  | {
      readonly type: "replay-refused";
      /** The hub's problem code: nothing_to_replay, replay_too_large, or another. */
      readonly code: string;
      readonly problem: string;
    }
  | { readonly type: "replay-progress"; readonly replay: Replay }
  | {
      readonly type: "preview";
      readonly rule: string;
      readonly preview: RulePreview;
    }
  | {
      readonly type: "preview-failed";
      readonly rule: string;
      readonly problem: string;
    }
  | { readonly type: "key"; readonly key: Key; readonly view: KeyView }
  /** Once a second. */
  | { readonly type: "tick" }
  /** A time an effect asked to be woken at. */
  | { readonly type: "wake" };

export type Msg = MsgBody & { readonly now: number };

export type Effect =
  | { readonly type: "read-apps" }
  /** The app's manifest at its current version, and its contract check. */
  | {
      readonly type: "read-app";
      readonly app: string;
      readonly version: string;
    }
  /** The active rule set and every rule's state. */
  | { readonly type: "read-rules" }
  /** GET /api/v1/events?limit=200, answered with a page message. */
  | { readonly type: "read-page" }
  | { readonly type: "read-event"; readonly id: string }
  /** Apply the rules folder after delayMs without another apply asked for. */
  | { readonly type: "apply"; readonly delayMs: number }
  | {
      readonly type: "replay";
      readonly request: ReplayRequest;
      readonly scope: ReplayScope;
    }
  | {
      readonly type: "poll-replay";
      readonly id: string;
      readonly delayMs: number;
    }
  /** The rule as its file reads now, previewed (ADR-0033 §7). */
  | {
      readonly type: "preview";
      readonly rule: string;
      readonly file: string | null;
    }
  /** Open url signed in: the session adds a sign-in link's fragment. */
  | { readonly type: "open"; readonly url: string }
  | { readonly type: "edit"; readonly file: string; readonly line: number }
  /** Send a wake message at this time. */
  | { readonly type: "wake"; readonly at: number }
  | { readonly type: "quit"; readonly code: 0 | 130 };
