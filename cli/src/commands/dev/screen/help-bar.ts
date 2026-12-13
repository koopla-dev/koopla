// The help bar (spec cli-dev §3.3): each key a cap in reverse video, then
// its label, bold while pressed. Under 120 cells the long labels shorten.
// A toast sits at the right end (§9); when both don't fit, the toast takes
// the bar's place from the left and only "? help  q quit" stay.
import { measure, type Grid } from "../../../kit/index.js";
import { helpBar, type HelpKey } from "../copy.js";
import { rightView, type State } from "../model/index.js";
import { saidText, toneOf } from "./text.js";

/** Under this width the long labels shorten (spec §3.3). */
export const SHORT_UNDER = 120;
/** The keys that stay beside a toast that doesn't fit with the bar. */
const KEPT = new Set(["?", "q"]);

/** The keys whose label is bold now (spec §3.3). */
function pressed(state: State): ReadonlySet<string> {
  const keys = new Set<string>();
  const { ui } = state;
  if (ui.focus === "apps") keys.add("1");
  if (ui.focus === "events") keys.add("2");
  const view = rightView(state).kind;
  if (ui.focus === "right" && (view === "rules" || view === "rule"))
    keys.add("3");
  if (ui.filter !== null) keys.add("/");
  if (ui.help) keys.add("?");
  if (ui.paused) keys.add("p");
  return keys;
}

/** Draws keys from col on, and returns the cells they took. */
function drawKeys(
  grid: Grid,
  row: number,
  col: number,
  keys: readonly HelpKey[],
  short: boolean,
  bold: ReadonlySet<string>,
): number {
  let at = col;
  keys.forEach((k, i) => {
    at += grid.write(row, at, ` ${k.key} `, { ground: "reverse" });
    const label = short ? (k.short ?? k.label) : k.label;
    at += grid.write(row, at, ` ${label}`, { bold: bold.has(k.key) });
    if (i < keys.length - 1) at += grid.write(row, at, "  ");
  });
  return at - col;
}

function keysWidth(keys: readonly HelpKey[], short: boolean): number {
  return keys.reduce(
    (sum, k, i) =>
      sum +
      3 +
      1 +
      measure(short ? (k.short ?? k.label) : k.label) +
      (i < keys.length - 1 ? 2 : 0),
    0,
  );
}

export function drawHelpBar(grid: Grid, state: State, row: number): void {
  const width = grid.width;
  const short = width < SHORT_UNDER;
  const keys = helpBar(state.ui.paused);
  const bold = pressed(state);
  const toast = state.toast;
  if (toast === null) {
    drawKeys(grid, row, 1, keys, short, bold);
    return;
  }
  const text = saidText(toast.said, { gap: " · ", details: null });
  const tone = toneOf(toast.said);
  const options = tone === undefined ? {} : { tone };
  const toastWidth = measure(text, { glyphs: grid.glyphs });
  const room = width - 2;
  if (keysWidth(keys, short) + 2 + toastWidth <= room) {
    drawKeys(grid, row, 1, keys, short, bold);
    grid.write(row, 1, text, { ...options, max: room, align: "right" });
    return;
  }
  const kept = keys.filter((k) => KEPT.has(k.key));
  const keptWidth = keysWidth(kept, short);
  drawKeys(grid, row, width - 1 - keptWidth, kept, short, bold);
  grid.write(row, 1, text, {
    ...options,
    max: Math.max(0, room - keptWidth - 2),
  });
}
