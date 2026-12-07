// The callout icons (spec §3.1): ⓘ and the bulb are the Docs board's paths;
// the warning triangle is new, drawn on the same 24px grid and stroke.
import type { Element } from "hast";
import { s } from "hastscript";
import type { Callout } from "./directives.ts";

const icons: Readonly<Record<Callout, { d: string; strokeWidth: string }>> = {
  note: {
    d: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8v.01M11 12h1v5h1",
    strokeWidth: "2",
  },
  tip: {
    d: "M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3",
    strokeWidth: "1.8",
  },
  warning: { d: "M12 4 2.5 20h19L12 4M12 10v4M12 17v.01", strokeWidth: "2" },
};

/** An 18px, aria-hidden icon in the colour of className. */
export function calloutIcon(kind: Callout, className: string): Element {
  const { d, strokeWidth } = icons[kind];
  return s(
    "svg",
    {
      width: "18",
      height: "18",
      viewBox: "0 0 24 24",
      ariaHidden: "true",
      class: `mt-2 size-icon flex-none ${className}`,
      fill: "none",
      stroke: "currentColor",
      strokeWidth,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    },
    s("path", { d }),
  );
}
