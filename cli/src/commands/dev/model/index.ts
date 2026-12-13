// The live model of koopla dev (ADR-0036 §5): pure. session.ts feeds it
// messages and runs its effects; the screen and the log read its state
// and transitions. This file is its public API.
export { initialState } from "./state.js";
export type {
  Config,
  EventView,
  Opened,
  Pane,
  ReplayRun,
  RightView,
  State,
  TestView,
  Toast,
  Ui,
} from "./state.js";
export {
  update,
  APPLY_DELAY_MS,
  REPLAY_POLL_MS,
  WAITING_READ_MS,
} from "./update.js";
export type { Step } from "./update.js";
export type { Effect, KeyView, Msg, MsgBody } from "./messages.js";
export type {
  DeliveryTransition,
  StateTransition,
  Transition,
} from "./transitions.js";
export type { RowStatus } from "./status.js";
export { deliveryStatus, eventStatus } from "./status.js";
export { MAX_ROWS, deliveryOf, eventOf } from "./rows.js";
export type { Row, RowStore } from "./rows.js";
export type {
  ApplyOutcome,
  FileProblem,
  RuleFileInfo,
  RuleItem,
  RulePlace,
} from "./rules.js";
export { placeOf } from "./rules.js";
export type { AppDetail, AppState, AppsState } from "./apps.js";
export type { LastFive } from "./windows.js";
export { pathOf, scopeOf } from "./keys.js";
export { TOAST_MS, QUIT_WINDOW_MS } from "./toasts.js";
export {
  appDetails,
  appRows,
  eventsMode,
  failedCalls,
  heldCalls,
  liveRows,
  matches,
  rightView,
  ruleDetails,
  ruleLines,
  ruleState,
  selectedApp,
  selectedRow,
  selectedRuleItem,
  statusBar,
} from "./select.js";
export type {
  AppDetails,
  AppRow,
  LiveRows,
  RuleDetails,
  RuleLine,
  RuleRowState,
  ShownRow,
  StatusBar,
} from "./select.js";
