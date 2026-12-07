// The colours the README's SVGs use, read from the tokens of each theme
// (design/specs/readme.md §3, §4.3). Nothing here is a literal colour.
import { theme, type Theme } from "../tokens.ts";

export interface Palette {
  readonly canvas: string;
  readonly inset: string;
  readonly surface: string;
  readonly border: string;
  readonly row: string;
  readonly wire: string;
  readonly accent: string;
  readonly primary: string;
  readonly muted: string;
  readonly subtle: string;
  readonly danger: string;
  readonly warning: string;
  readonly info: string;
}

export function paletteOf(name: Theme): Palette {
  const { values } = theme(name);
  const color = (path: string): string => {
    const value = values.get(`color.${path}`);
    if (typeof value !== "string") {
      throw new Error(`color.${path} isn't a colour in the ${name} theme`);
    }
    return value.toUpperCase();
  };
  return {
    canvas: color("bg.canvas"),
    inset: color("bg.inset"),
    surface: color("bg.surface"),
    border: color("border.default"),
    row: color("border.row"),
    wire: color("border.wire"),
    // accent.fg is accent.default in dark and the readable green in light.
    accent: color("accent.fg"),
    primary: color("text.primary"),
    muted: color("text.muted"),
    subtle: color("text.subtle"),
    danger: color("status.danger"),
    warning: color("status.warning"),
    info: color("status.info"),
  };
}

/** The grid's line opacity on the hero, per theme (§3). */
export const GRID_OPACITY: Readonly<Record<Theme, number>> = {
  dark: 0.03,
  light: 0.04,
};
