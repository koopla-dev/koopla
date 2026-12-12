// update(state, msg) → the next state, the effects to run and what
// happened (ADR-0033 §5). Pure: time comes in on every message, and the
// session runs the effects.
import type {
  App,
  EventSummary,
  Replay,
  ReplayStarted,
} from "@koopla/spec/types";
import { APPS, REPLAY, RULES, type Said } from "../copy.js";
import { isWaiting, pausedBy, receiveApps } from "./apps.js";
import { onKey, readApp } from "./keys.js";
import type { Effect, Msg } from "./messages.js";
import { afterApply, rulesUsing, type ApplyOutcome } from "./rules.js";
import { upsert } from "./rows.js";
import { failedCalls, heldCalls, rightView, selectedApp } from "./select.js";
import type { State } from "./state.js";
import { expire, toast } from "./toasts.js";
import type { Transition } from "./transitions.js";
import { lastFive, record } from "./windows.js";

export interface Step {
  readonly state: State;
  readonly effects: readonly Effect[];
  /** What happened, for the log and JSON Lines, in order. */
  readonly transitions: readonly Transition[];
}

/** How often a waiting app's presence is read (ADR-0033 §4). */
export const WAITING_READ_MS = 5000;
/** An apply waits this long after the last change (ADR-0033 §7). */
export const APPLY_DELAY_MS = 300;
/** How often a running replay is read (ADR-0033 §10). */
export const REPLAY_POLL_MS = 500;
/** The most calls one replay takes (ADR-0024). */
const REPLAY_LIMIT = 1000;

/** A step being built: effects and transitions add up. */
class Builder {
  effects: Effect[] = [];
  transitions: Transition[] = [];
  constructor(public state: State) {}

  toast(said: Said): void {
    const shown = toast(this.state, said);
    this.state = shown.state;
    this.effects.push(...shown.effects);
  }

  step(): Step {
    return {
      state: this.state,
      effects: this.effects,
      transitions: this.transitions,
    };
  }
}

export function update(before: State, msg: Msg): Step {
  const b = new Builder(
    expire({ ...before, now: Math.max(before.now, msg.now) }),
  );
  switch (msg.type) {
    case "stream":
      switch (msg.event.kind) {
        case "hub":
          b.state = { ...b.state, hub: "online" };
          refetch(b);
          break;
        case "invalidate":
          if (msg.event.topics.includes("apps")) {
            readApps(b);
            if (b.state.rules.refusedByHub)
              b.effects.push({ type: "apply", delayMs: APPLY_DELAY_MS });
          }
          if (msg.event.topics.includes("rules"))
            b.effects.push({ type: "read-rules" });
          break;
        case "activity":
          activity(b, msg.event.events);
          break;
        case "gap":
          b.effects.push({ type: "read-page" });
          break;
      }
      break;
    case "stream-lost":
      b.state = { ...b.state, hub: "reconnecting" };
      break;
    case "apps":
      apps(b, msg.apps);
      break;
    case "app-detail": {
      const details = new Map(b.state.apps.details);
      details.set(msg.app, { manifest: msg.manifest, check: msg.check });
      b.state = { ...b.state, apps: { ...b.state.apps, details } };
      break;
    }
    case "rules":
      b.state = {
        ...b.state,
        rules: {
          ...b.state.rules,
          set: msg.set,
          states: new Map(msg.states.map((s) => [s.rule, s])),
        },
      };
      break;
    case "page":
      activity(b, [...msg.events].reverse());
      break;
    case "event-detail":
      if (b.state.event?.id === msg.detail.id)
        b.state = {
          ...b.state,
          event: { ...b.state.event, detail: msg.detail, problem: null },
        };
      break;
    case "event-failed":
      if (b.state.event?.id === msg.id)
        b.state = {
          ...b.state,
          event: { ...b.state.event, problem: msg.problem },
        };
      break;
    case "rules-saved":
      b.effects.push({ type: "apply", delayMs: APPLY_DELAY_MS });
      break;
    case "applied":
      applied(b, msg.outcome);
      break;
    case "replay-started":
      replayStarted(b, msg.started);
      break;
    case "replay-refused":
      replayRefused(b, msg.code, msg.problem);
      break;
    case "replay-progress":
      replayProgress(b, msg.replay);
      break;
    case "preview":
      if (b.state.test?.rule === msg.rule)
        b.state = {
          ...b.state,
          test: {
            ...b.state.test,
            status: "done",
            preview: msg.preview,
            problem: null,
          },
        };
      break;
    case "preview-failed":
      if (b.state.test?.rule === msg.rule)
        b.state = {
          ...b.state,
          test: { ...b.state.test, status: "failed", problem: msg.problem },
        };
      break;
    case "key": {
      const stepped = onKey(b.state, msg.key, msg.view);
      b.state = stepped.state;
      b.effects.push(...stepped.effects);
      b.state = shown(b.state, false);
      break;
    }
    case "tick": {
      b.state = shown(b.state, true);
      const paired = b.state.apps.paired?.app;
      if (
        paired !== undefined &&
        isWaiting(b.state.apps, paired) &&
        b.state.now - b.state.apps.readAt >= WAITING_READ_MS
      )
        readApps(b);
      break;
    }
    case "wake":
      break;
  }
  return b.step();
}

function readApps(b: Builder): void {
  b.state = { ...b.state, apps: { ...b.state.apps, readAt: b.state.now } };
  b.effects.push({ type: "read-apps" });
}

/** A hub message: refetch everything shown (ADR-0008 §3). */
function refetch(b: Builder): void {
  readApps(b);
  b.effects.push({ type: "read-rules" }, { type: "read-page" });
  if (b.state.event !== null)
    b.effects.push({ type: "read-event", id: b.state.event.id });
}

function activity(b: Builder, events: readonly EventSummary[]): void {
  const { store, transitions } = upsert(b.state.rows, events);
  b.state = {
    ...b.state,
    rows: store,
    windows: record(b.state.windows, transitions, b.state.now),
  };
  b.transitions.push(...transitions);
  const open = b.state.event;
  const now = open === null ? undefined : store.events.get(open.id)?.summary;
  if (open !== null && now !== undefined && now.changes > open.changes) {
    b.state = { ...b.state, event: { ...open, changes: now.changes } };
    b.effects.push({ type: "read-event", id: open.id });
  }
}

function apps(b: Builder, list: readonly App[]): void {
  const { apps: next, changes } = receiveApps(b.state.apps, list);
  b.state = { ...b.state, apps: next };
  if (b.state.ui.app === null) {
    const first = selectedApp(b.state);
    if (first !== undefined)
      b.state = { ...b.state, ui: { ...b.state.ui, app: first.app } };
  }
  const at = b.state.now;
  for (const change of changes) {
    const { app } = change;
    switch (change.kind) {
      case "connected":
        b.transitions.push({ kind: "app-connected", at, app });
        break;
      case "offline":
        b.transitions.push({
          kind: "app-offline",
          at,
          app,
          held: heldCalls(b.state.rows, app.app),
        });
        b.toast(APPS.offline(app.app));
        break;
      case "back": {
        const held = heldCalls(b.state.rows, app.app);
        b.transitions.push({ kind: "app-back", at, app, held });
        b.toast(APPS.back(app.app, held));
        break;
      }
      case "published": {
        const breaks = pausedBy(app);
        const states = b.state.rules.states;
        const paused = breaks.filter(
          (rule) =>
            !(states.get(rule)?.pauses ?? []).some((p) => p.cause === "manual"),
        );
        const rules = rulesUsing(b.state.rules, app.app);
        b.transitions.push({
          kind: "published",
          at,
          app,
          previous: change.previous,
          rules,
          breaks,
          paused,
        });
        b.toast(
          breaks.length > 0
            ? APPS.breaks(app.app, app.current.version, breaks.length, paused)
            : APPS.published(app.app, app.current.version, rules),
        );
        break;
      }
    }
  }
  b.effects.push(...readApp(b.state));
}

function applied(b: Builder, outcome: ApplyOutcome): void {
  b.state = {
    ...b.state,
    rules: afterApply(b.state.rules, outcome, b.state.now),
  };
  const at = b.state.now;
  switch (outcome.kind) {
    case "applied":
      b.transitions.push({
        kind: "rules-applied",
        at,
        files: outcome.saved,
        changed: outcome.changed,
        added: outcome.added,
        removed: outcome.removed,
      });
      b.toast(
        RULES.applied(
          outcome.saved,
          outcome.changed.length,
          outcome.added.length,
          outcome.removed.length,
        ),
      );
      break;
    case "unchanged":
      break;
    case "refused": {
      const files = outcome.files.filter((f) => f.problems.length > 0);
      b.transitions.push({ kind: "rules-refused", at, files });
      const [file] = files;
      const [problem] = file?.problems ?? [];
      if (file !== undefined && problem !== undefined)
        b.toast(
          problem.code === "rule_incompatible" && problem.rule !== undefined
            ? RULES.wouldBreak(problem.rule, problem.message)
            : RULES.didntLoad(file.path, problem.line, problem.message),
        );
      break;
    }
  }
  // A test shown runs again after each reload (spec §8.3).
  const test = b.state.test;
  if (test !== null && outcome.kind !== "unchanged") {
    b.state = { ...b.state, test: { ...test, status: "running", since: at } };
    const file =
      outcome.files.find((f) => f.rules.some((r) => r.id === test.rule))
        ?.file ?? null;
    b.effects.push({ type: "preview", rule: test.rule, file });
  }
}

function replayStarted(b: Builder, started: ReplayStarted): void {
  const run = b.state.replay;
  if (run === null) return;
  const going = started.calls.filter((c) => c.skip === null);
  const skipped = started.calls.filter((c) => c.skip !== null);
  const [first] = skipped;
  if (first?.skip !== null && first?.skip !== undefined)
    b.toast(REPLAY.skipped(skipped.length, first.skip.code, first.rule));
  else
    b.toast(
      REPLAY.started(going.length, [
        ...new Set(going.map((c) => `${c.app}.${c.action}`)),
      ]),
    );
  if (going.length === 0) {
    b.state = { ...b.state, replay: null };
    return;
  }
  b.state = {
    ...b.state,
    replay: { ...run, id: started.replay.id, calls: going.length },
  };
  b.effects.push({
    type: "poll-replay",
    id: started.replay.id,
    delayMs: REPLAY_POLL_MS,
  });
}

function replayRefused(b: Builder, code: string, problem: string): void {
  const run = b.state.replay;
  b.state = { ...b.state, replay: null };
  if (run === null) return;
  if (code === "nothing_to_replay") b.toast(REPLAY.nothing(run.scope));
  else if (code === "replay_too_large") {
    // The hub doesn't say how many: the rows held can, once they're over.
    const failed = failedCalls(b.state.rows, run.scope);
    b.toast(REPLAY.tooLarge(failed > REPLAY_LIMIT ? failed : null));
  } else b.toast(REPLAY.refused(problem));
}

function replayProgress(b: Builder, replay: Replay): void {
  const run = b.state.replay;
  if (run?.id !== replay.id) return;
  const { pending, sending, delivered, failed } = replay.progress;
  if (pending + sending > 0) {
    b.effects.push({
      type: "poll-replay",
      id: replay.id,
      delayMs: REPLAY_POLL_MS,
    });
    return;
  }
  b.state = { ...b.state, replay: null };
  b.toast(
    failed > 0
      ? REPLAY.failedAgain(failed, replay.count, replay.failures[0])
      : REPLAY.delivered(delivered, replay.count, b.state.now - run.startedAt),
  );
}

/**
 * LAST 5 MIN of what's shown: the selected app, and the rule open. On the
 * clock's tick all of them, at most once a second; after a key only what
 * wasn't shown before.
 */
function shown(state: State, all: boolean): State {
  const keys: string[] = [];
  const app = selectedApp(state);
  if (app !== undefined) keys.push(`app:${app.app}`);
  const view = rightView(state);
  if (view.kind === "rule") keys.push(`rule:${view.rule}`);
  if (!all && keys.every((k) => state.lastFive.has(k))) return state;
  const next = new Map(
    keys.map((key) => {
      const known = all ? undefined : state.lastFive.get(key);
      if (known !== undefined) return [key, known] as const;
      const [kind, id] = splitKey(key);
      const series =
        kind === "app"
          ? state.windows.apps.get(id)
          : state.windows.rules.get(id);
      return [key, lastFive(series, state.now)] as const;
    }),
  );
  return { ...state, lastFive: next };
}

function splitKey(key: string): [string, string] {
  const at = key.indexOf(":");
  return [key.slice(0, at), key.slice(at + 1)];
}
