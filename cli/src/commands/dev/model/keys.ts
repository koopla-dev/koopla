// Focus and keys (spec cli-dev §4): what each key does where. Typing goes
// to the filter only while its input is open; with the help overlay open,
// only Esc, ?, q and Ctrl-C act.
import type { Key } from "../../../kit/index.js";
import {
  QUIT_AGAIN,
  REPLAY,
  cantOpen,
  editorUnset,
  opened,
  type ReplayScope,
} from "../copy.js";
import type { Effect, KeyView } from "./messages.js";
import { placeOf, ruleItems, type RulePlace } from "./rules.js";
import {
  appRows,
  liveRows,
  rightView,
  selectedApp,
  selectedRow,
  selectedRuleItem,
} from "./select.js";
import type { Opened, Pane, RightView, State, Ui } from "./state.js";
import { QUIT_WINDOW_MS, dismiss, toast } from "./toasts.js";

export interface Step {
  readonly state: State;
  readonly effects: readonly Effect[];
}

const stay = (state: State): Step => ({ state, effects: [] });

const withUi = (state: State, ui: Partial<Ui>): State => ({
  ...state,
  ui: { ...state.ui, ...ui },
});

const PANES: readonly Pane[] = ["apps", "events", "right"];

/** One key, after any toast that stays until a key has gone. */
export function onKey(before: State, key: Key, view: KeyView): Step {
  const state = dismiss(before);
  if (key.name === "ctrlC")
    return { state, effects: [{ type: "quit", code: 130 }] };
  const text = key.name === "text" ? key.text : null;
  if (state.ui.help) {
    if (key.name === "escape" || text === "?")
      return stay(withUi(state, { help: false }));
    return text === "q" ? quit(state) : stay(state);
  }
  const { filter } = state.ui;
  if (filter?.editing === true) {
    if (text !== null)
      return stay(
        withUi(state, { filter: { ...filter, text: filter.text + text } }),
      );
    if (key.name === "backspace")
      return stay(
        withUi(state, { filter: { ...filter, text: dropLast(filter.text) } }),
      );
    if (key.name === "enter")
      return stay(
        withUi(state, {
          filter: filter.text === "" ? null : { ...filter, editing: false },
        }),
      );
    if (key.name === "escape") return stay(withUi(state, { filter: null }));
  }
  switch (key.name) {
    case "up":
      return move(state, -1, view);
    case "down":
      return move(state, 1, view);
    case "pageUp":
      return move(state, -view.page, view);
    case "pageDown":
      return move(state, view.page, view);
    case "home":
      return move(state, "top", view);
    case "end":
      return move(state, "bottom", view);
    case "tab":
      return stay(focus(state, step(state.ui.focus, 1)));
    case "backTab":
      return stay(focus(state, step(state.ui.focus, -1)));
    case "enter":
      return enter(state);
    case "escape":
      return stay(escape(state));
    case "text":
      return onText(state, key.text, view);
    default:
      return stay(state);
  }
}

function onText(state: State, text: string, view: KeyView): Step {
  switch (text) {
    case "j":
      return move(state, 1, view);
    case "k":
      return move(state, -1, view);
    case "g":
      return move(state, "top", view);
    case "G":
      return move(state, "bottom", view);
    case "1":
      return stay(focus(state, "apps"));
    case "2":
      return stay(focus(state, "events"));
    case "3":
      return stay(openRules(state));
    case "/":
      return stay(
        withUi(focus(state, "events"), {
          filter: { text: state.ui.filter?.text ?? "", editing: true },
        }),
      );
    case "p":
      return stay(pause(state));
    case "r":
      return replay(state);
    case "o":
      return open(state);
    case "t":
      return test(state);
    case "e":
      return edit(state);
    case "?":
      return stay(withUi(state, { help: true }));
    case "q":
      return quit(state);
    default:
      return stay(state);
  }
}

const segmenter = new Intl.Segmenter();

function dropLast(text: string): string {
  const parts = [...segmenter.segment(text)];
  return parts
    .slice(0, -1)
    .map((p) => p.segment)
    .join("");
}

function quit(state: State): Step {
  const armed = state.ui.quitArmedAt;
  if (armed !== null && state.now - armed <= QUIT_WINDOW_MS)
    return { state, effects: [{ type: "quit", code: 0 }] };
  return toast(
    withUi(state, { quitArmedAt: state.now }),
    QUIT_AGAIN,
    QUIT_WINDOW_MS,
  );
}

const step = (pane: Pane, by: 1 | -1): Pane =>
  PANES[(PANES.indexOf(pane) + by + PANES.length) % PANES.length] ?? "apps";

/**
 * Focus a pane. In compact layout the right pane is open while it has
 * focus or until Live events gets it back (spec §4).
 */
function focus(state: State, pane: Pane): State {
  const rightOpen =
    pane === "right" ? true : pane === "events" ? false : state.ui.rightOpen;
  return withUi(state, { focus: pane, rightOpen });
}

/** Opens a view in the right pane and moves focus into it. */
function push(state: State, view: RightView, from: Pane): State {
  const opened: Opened = { view, from };
  return withUi(state, {
    stack: [...state.ui.stack, opened],
    focus: "right",
    rightOpen: true,
    scroll: 0,
  });
}

function openRules(state: State): State {
  const top = state.ui.stack.at(-1)?.view;
  if (top?.kind === "rules") return focus(state, "right");
  if (top?.kind === "rule")
    return withUi(focus(state, "right"), {
      stack: state.ui.stack.slice(0, -1),
      scroll: 0,
    });
  return push(state, { kind: "rules" }, state.ui.focus);
}

function pause(state: State): State {
  if (state.ui.paused)
    return withUi(state, {
      paused: false,
      holding: false,
      frozenAt: null,
      row: null,
    });
  return withUi(state, {
    paused: true,
    frozenAt: state.ui.frozenAt ?? state.rows.seq,
  });
}

type Delta = number | "top" | "bottom";

const target = (index: number, delta: Delta, length: number): number =>
  Math.max(
    0,
    Math.min(
      length - 1,
      delta === "top" ? 0 : delta === "bottom" ? length - 1 : index + delta,
    ),
  );

function move(state: State, delta: Delta, view: KeyView): Step {
  switch (state.ui.focus) {
    case "apps":
      return moveApps(state, delta);
    case "events":
      return stay(moveEvents(state, delta));
    case "right": {
      const shown = rightView(state);
      if (shown.kind === "rules") return stay(moveRules(state, delta));
      const scroll =
        delta === "top"
          ? 0
          : delta === "bottom"
            ? view.scrollMax
            : Math.max(0, Math.min(view.scrollMax, state.ui.scroll + delta));
      return stay(withUi(state, { scroll }));
    }
  }
}

/** Moving in Apps shows the app's details in the right pane (spec §4). */
function moveApps(state: State, delta: Delta): Step {
  const ids = appRows(state).map((r) => r.app.app);
  if (ids.length === 0) return stay(state);
  const current = selectedApp(state)?.app;
  const index = target(
    current === undefined ? 0 : ids.indexOf(current),
    delta,
    ids.length,
  );
  const app = ids[index] ?? null;
  const next = withUi(state, { app, stack: [], scroll: 0 });
  return { state: next, effects: readApp(next) };
}

/** Reads the selected app's details when the view doesn't have them yet. */
export function readApp(state: State): Effect[] {
  const app = selectedApp(state);
  if (app === undefined) return [];
  const known = state.apps.details.get(app.app)?.manifest?.version;
  return known === app.current.version
    ? []
    : [{ type: "read-app", app: app.app, version: app.current.version }];
}

/**
 * Moving down holds the pane; ↑ from the top row, g and Home go back to
 * live (spec §6.3).
 */
function moveEvents(state: State, delta: Delta): State {
  const { rows } = liveRows(state);
  if (rows.length === 0) return state;
  const held = state.ui.holding
    ? Math.max(
        0,
        rows.findIndex((r) => r.row.key === state.ui.row),
      )
    : 0;
  const index = target(held, delta, rows.length);
  if (delta === "top" || (delta === -1 && held === 0))
    return withUi(state, {
      holding: false,
      row: null,
      frozenAt: state.ui.paused ? state.ui.frozenAt : null,
    });
  if (!state.ui.holding && index === 0) return state;
  return withUi(state, {
    holding: true,
    frozenAt: state.ui.frozenAt ?? state.rows.seq,
    row: rows[index]?.row.key ?? null,
  });
}

function moveRules(state: State, delta: Delta): State {
  const items = ruleItems(state.rules);
  if (items.length === 0) return state;
  const current = selectedRuleItem(state)?.key;
  const index = target(
    current === undefined ? 0 : items.findIndex((i) => i.key === current),
    delta,
    items.length,
  );
  return withUi(state, { rule: items[index]?.key ?? null });
}

function enter(state: State): Step {
  switch (state.ui.focus) {
    case "apps":
      return stay(withUi(focus(state, "right"), { stack: [], scroll: 0 }));
    case "events": {
      const row = selectedRow(state);
      if (row === undefined) return stay(state);
      return openEvent(state, row.event.id, row.event.changes, "events");
    }
    case "right": {
      const view = rightView(state);
      if (view.kind === "rules") {
        const item = selectedRuleItem(state);
        if (item?.kind !== "rule") return stay(state);
        return stay(
          push(state, { kind: "rule", rule: item.rule.rule }, "right"),
        );
      }
      if (
        view.kind === "event" &&
        state.event !== null &&
        state.event.problem !== null
      )
        return openEvent(state, view.id, state.event.changes, null);
      return stay(state);
    }
  }
}

/** Opens an event, or reads it again when from is null. */
function openEvent(
  state: State,
  id: string,
  changes: number,
  from: Pane | null,
): Step {
  const pushed =
    from === null ? state : push(state, { kind: "event", id }, from);
  return {
    state: {
      ...pushed,
      event: { id, since: state.now, detail: null, problem: null, changes },
    },
    effects: [{ type: "read-event", id }],
  };
}

/** Esc: the filter, then back one step (spec §4). */
function escape(state: State): State {
  if (state.ui.filter !== null && state.ui.focus === "events")
    return withUi(state, { filter: null });
  if (state.ui.focus !== "right") return state;
  const top = state.ui.stack.at(-1);
  if (top === undefined)
    return withUi(state, { focus: "apps", rightOpen: false });
  const stack = state.ui.stack.slice(0, -1);
  const below = stack.at(-1)?.view;
  return {
    // Back in Apps or Live events, compact layout shows Live events again.
    ...withUi(state, {
      focus: top.from,
      stack,
      scroll: 0,
      rightOpen: top.from === "right",
    }),
    event: below?.kind === "event" ? state.event : null,
    test: top.view.kind === "rule" ? null : state.test,
  };
}

/** What r and o act on (spec §7.2, §9). */
export function scopeOf(state: State): ReplayScope | null {
  const app = (): ReplayScope | null => {
    const a = selectedApp(state);
    return a === undefined ? null : { kind: "app", app: a.app };
  };
  switch (state.ui.focus) {
    case "apps":
      return app();
    case "events": {
      const row = selectedRow(state);
      return row === undefined ? null : { kind: "event", id: row.event.id };
    }
    case "right": {
      const view = rightView(state);
      switch (view.kind) {
        case "app":
          return app();
        case "event":
          return { kind: "event", id: view.id };
        case "rule":
          return { kind: "rule", rule: view.rule };
        case "rules": {
          const item = selectedRuleItem(state);
          return item?.kind === "rule"
            ? { kind: "rule", rule: item.rule.rule }
            : null;
        }
      }
    }
  }
}

/** r: one replay at a time, with the current rules (ADR-0033 §10). */
function replay(state: State): Step {
  if (state.replay !== null) return toast(state, REPLAY.running);
  const scope = scopeOf(state);
  if (scope === null) return stay(state);
  const select =
    scope.kind === "app"
      ? { app: scope.app }
      : scope.kind === "event"
        ? { ids: [scope.id] }
        : { rule: scope.rule };
  return {
    state: {
      ...state,
      replay: { scope, select, startedAt: state.now, id: null, calls: 0 },
    },
    effects: [
      { type: "replay", request: { select, against: "current" }, scope },
    ],
  };
}

/** The dashboard's page for what's selected (ADR-0033 §9). */
export function pathOf(scope: ReplayScope | null): string {
  if (scope === null) return "/";
  switch (scope.kind) {
    case "app":
      return `/apps/${encodeURIComponent(scope.app)}`;
    case "event":
      return `/events?event=${encodeURIComponent(scope.id)}`;
    case "rule":
      return `/rules?rule=${encodeURIComponent(scope.rule)}`;
  }
}

function open(state: State): Step {
  const url = `${state.config.hub}${pathOf(scopeOf(state))}`;
  if (!state.config.opener) return toast(state, cantOpen(url));
  const shown = toast(state, opened(url));
  return {
    state: shown.state,
    effects: [{ type: "open", url }, ...shown.effects],
  };
}

/** t: the selected rule, shown with its test under it (spec §8.3). */
function test(state: State): Step {
  if (state.ui.focus !== "right") return stay(state);
  const view = rightView(state);
  let rule: string;
  let next = state;
  if (view.kind === "rule") rule = view.rule;
  else if (view.kind === "rules") {
    const item = selectedRuleItem(state);
    if (item?.kind !== "rule") return stay(state);
    rule = item.rule.rule;
    next = push(state, { kind: "rule", rule }, "right");
  } else return stay(state);
  return {
    state: {
      ...next,
      test: {
        rule,
        since: state.now,
        status: "running",
        preview: null,
        problem: null,
      },
    },
    effects: [
      { type: "preview", rule, file: placeOf(state.rules, rule)?.file ?? null },
    ],
  };
}

/** What e opens: a rule's file at its line, or a file at its first problem (spec §8.4). */
function editTarget(state: State): RulePlace | null {
  const view = state.ui.focus === "right" ? rightView(state) : null;
  if (view?.kind === "rule") return placeOf(state.rules, view.rule);
  if (view?.kind === "rules") {
    const item = selectedRuleItem(state);
    if (item === undefined) return null;
    if (item.kind === "rule") return placeOf(state.rules, item.rule.rule);
    return {
      path: item.file.path,
      file: item.file.file,
      line: item.file.problems[0]?.line ?? 1,
    };
  }
  const id =
    view?.kind === "event"
      ? view.id
      : state.ui.focus === "events"
        ? selectedRow(state)?.event.id
        : undefined;
  if (id === undefined) return null;
  const deliveries = state.rows.events.get(id)?.summary.deliveries ?? [];
  const rule = (deliveries.find((d) => d.state === "failed") ?? deliveries[0])
    ?.rule;
  return rule === undefined ? null : placeOf(state.rules, rule);
}

function edit(state: State): Step {
  const place = editTarget(state);
  if (place === null) return stay(state);
  if (!state.config.editor)
    return toast(state, editorUnset(place.path, place.line));
  return {
    state,
    effects: [{ type: "edit", file: place.file, line: place.line }],
  };
}
