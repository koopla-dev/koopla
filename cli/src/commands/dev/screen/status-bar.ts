// The status bar (spec cli-dev §3.1): "koopla dev", the hub, the apps, the
// rules, the rate with its sparkline, and the clock at the right. Too
// narrow, it drops the sparkline, then the clock, then the rate, then the
// rules; koopla dev, the hub and the apps always show.
import {
  clockText,
  itemsOf,
  linesOf,
  measure,
  sparkline,
  t,
  type Grid,
  type Text,
} from "../../../kit/index.js";
import { shortAddress } from "../../../hub/index.js";
import {
  ONLINE,
  RECONNECTING,
  TITLE,
  appsSegment,
  rate,
  rulesSegment,
} from "../copy.js";
import type { StatusBar } from "../model/index.js";
import type { Look } from "./look.js";
import { joined } from "./text.js";

/** What can be dropped, in the order it goes. */
type Optional = "spark" | "clock" | "rate" | "rules";
const DROP_ORDER: readonly Optional[] = ["spark", "clock", "rate", "rules"];

export function drawStatusBar(
  grid: Grid,
  bar: StatusBar,
  row: number,
  look: Look,
): void {
  const width = grid.width;
  grid.fill({ row, col: 0, width, height: 1 }, { ground: "bar", bold: true });
  const separator = ` ${linesOf(false, look.glyphs).down} `;
  const spark = sparkline(bar.spark, look.glyphs);
  const clock = ` ${clockText(look.clock(bar.now), false)} `;
  const head = ` ${TITLE} `;
  const segments = (shown: ReadonlySet<Optional>): Text => {
    const parts: Text[] = [
      [
        shortAddress(bar.hub),
        " ",
        t.symbol(bar.online ? "live" : "retrying"),
        ` ${bar.online ? ONLINE : RECONNECTING}`,
      ],
      joined(appsSegment(bar.apps, bar.offline)),
    ];
    if (shown.has("rules"))
      parts.push(joined(rulesSegment(bar.rules, bar.notLoaded, bar.paused)));
    if (shown.has("rate"))
      parts.push(
        shown.has("spark") && spark !== ""
          ? `${rate(bar.rate)} ${spark}`
          : rate(bar.rate),
      );
    // The reversed "koopla dev" ends in a space, so its separator has none before it.
    return [separator.trimStart(), ...itemsOf(joined(parts, separator)), " "];
  };
  const shown = new Set<Optional>(DROP_ORDER);
  const fits = (): boolean =>
    measure(head) +
      measure(segments(shown), look) +
      (shown.has("clock") ? measure(clock) : 0) <=
    width;
  for (const part of DROP_ORDER) {
    if (fits()) break;
    shown.delete(part);
  }
  const used = grid.write(row, 0, head, { ground: "segment", bold: true });
  grid.write(row, used, segments(shown), { ground: "bar", bold: true });
  if (shown.has("clock"))
    grid.write(row, 0, clock, {
      ground: "bar",
      bold: true,
      align: "right",
      max: width,
    });
}
