// The live model's state (ADR-0033 §5). It holds no size: the screen and
// the log read it, so a resize that switches views keeps focus, selection,
// filter and pause (spec cli-dev §1, §11).
import type {
  EventDetail,
  ReplaySelection,
  RulePreview,
} from "@koopla/spec/types";
import type { ReplayScope, Said } from "../copy.js";
import { initialApps, type AppsState } from "./apps.js";
import { emptyRows, type RowStore } from "./rows.js";
import { emptyRules, type RulesState } from "./rules.js";
import type { LastFive, Windows } from "./windows.js";
import { emptyWindows } from "./windows.js";

/** What the session knows when the view starts. */
export interface Config {
  /** The hub's URL, such as http://localhost:7400. */
  readonly hub: string;
  /** This session joined a dev hub another koopla dev owns. */
  readonly joined: boolean;
  /** The app this session paired, and when, or null. */
  readonly paired: { readonly app: string; readonly at: number } | null;
  /** $VISUAL or $EDITOR is set, so e can open a file. */
  readonly editor: boolean;
  /** This machine can open a browser, so o opens rather than shows the URL. */
  readonly opener: boolean;
  readonly now: number;
}

export type Pane = "apps" | "events" | "right";

/** What the right pane shows besides the selected app's details (spec §4). */
export type RightView =
  | { readonly kind: "event"; readonly id: string }
  | { readonly kind: "rules" }
  | { readonly kind: "rule"; readonly rule: string };

/** A view the right pane opened, and the pane Esc goes back to. */
export interface Opened {
  readonly view: RightView;
  readonly from: Pane;
}

export interface Ui {
  readonly focus: Pane;
  /** Opened views, oldest first. Empty: the selected app's details. */
  readonly stack: readonly Opened[];
  /** In compact layout, the right pane takes Live events' place (spec §3). */
  readonly rightOpen: boolean;
  /** The right pane's scroll, in lines. */
  readonly scroll: number;
  readonly app: string | null;
  /** The rules list's selected item: "rule:<id>" or "file:<path>". */
  readonly rule: string | null;
  /** The selected Live events row's key, while holding or paused. */
  readonly row: string | null;
  /** Live events follows the newest row, or holds (spec §6.3). */
  readonly holding: boolean;
  readonly paused: boolean;
  /** The newest row seq shown while holding or paused. */
  readonly frozenAt: number | null;
  readonly filter: { readonly text: string; readonly editing: boolean } | null;
  readonly help: boolean;
  /** When q was pressed once, for "a second within 2 s quits". */
  readonly quitArmedAt: number | null;
}

export interface Toast {
  readonly id: number;
  readonly said: Said;
  /** When it goes, or null for one that stays until the next key. */
  readonly until: number | null;
}

/** The event open in the right pane, and its read (spec §7.1). */
export interface EventView {
  readonly id: string;
  readonly since: number;
  readonly detail: EventDetail | null;
  /** The hub's problem title, when the read failed. */
  readonly problem: string | null;
  /** The changes the detail was read at, to read again when they grow. */
  readonly changes: number;
}

/** The test of a rule (spec §8.3). */
export interface TestView {
  readonly rule: string;
  readonly since: number;
  readonly status: "running" | "done" | "failed";
  readonly preview: RulePreview | null;
  readonly problem: string | null;
}

/** The replay this session runs, one at a time (ADR-0033 §10). */
export interface ReplayRun {
  readonly scope: ReplayScope;
  readonly select: ReplaySelection;
  readonly startedAt: number;
  /** Null until the hub started it. */
  readonly id: string | null;
  /** The calls it replays, skips left out. */
  readonly calls: number;
}

export interface State {
  readonly config: Config;
  readonly now: number;
  readonly hub: "online" | "reconnecting";
  readonly apps: AppsState;
  readonly rules: RulesState;
  readonly rows: RowStore;
  readonly windows: Windows;
  /** LAST 5 MIN of what's shown, computed at most once a second: "app:<id>", "rule:<id>". */
  readonly lastFive: ReadonlyMap<string, LastFive>;
  readonly ui: Ui;
  readonly toast: Toast | null;
  readonly event: EventView | null;
  readonly test: TestView | null;
  readonly replay: ReplayRun | null;
}

export function initialState(config: Config): State {
  return {
    config,
    now: config.now,
    hub: "online",
    apps: initialApps(config.paired, config.now),
    rules: emptyRules,
    rows: emptyRows,
    windows: emptyWindows,
    lastFive: new Map(),
    ui: {
      focus: "apps",
      stack: [],
      rightOpen: false,
      scroll: 0,
      app: config.paired?.app ?? null,
      rule: null,
      row: null,
      holding: false,
      paused: false,
      frozenAt: null,
      filter: null,
      help: false,
      quitArmedAt: null,
    },
    toast: null,
    event: null,
    test: null,
    replay: null,
  };
}
