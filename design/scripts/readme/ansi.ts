// Turns a terminal transcript's ANSI colour into styled runs, by role, for
// the README's demo (design/specs/readme.md §4.3). Only the SGR codes the
// CLI and git print are known; any other escape is an error, so a new one
// can't slip into the demo unstyled.

/** What a run of text is, by the terminal colour it was printed in. */
export type Role =
  "default" | "dim" | "green" | "red" | "yellow" | "blue" | "cyan";

export interface Run {
  readonly text: string;
  readonly role: Role;
  readonly bold: boolean;
}

/** One line of output: its runs, in order. */
export type Line = readonly Run[];

// eslint-disable-next-line no-control-regex -- matching escape sequences is the point
const SGR = /\u001b\[([0-9;]*)m/gu;
const ESC = "\u001b";

const FOREGROUND: Readonly<Record<number, Role>> = {
  31: "red",
  32: "green",
  33: "yellow",
  34: "blue",
  36: "cyan",
  39: "default",
  90: "dim",
};

/** Parses output into lines of styled runs. Style carries across lines. */
export function parseAnsi(output: string): Line[] {
  let role: Role = "default";
  let bold = false;
  return output.split("\n").map((raw) => {
    const runs: Run[] = [];
    let at = 0;
    const push = (text: string) => {
      if (text.includes(ESC)) {
        throw new Error(`Unknown escape sequence in ${JSON.stringify(raw)}`);
      }
      if (text !== "") runs.push({ text, role, bold });
    };
    for (const match of raw.matchAll(SGR)) {
      push(raw.slice(at, match.index));
      at = match.index + match[0].length;
      const codes = (match[1] ?? "").split(";").map((c) => Number(c || "0"));
      for (const code of codes) {
        if (code === 0) {
          role = "default";
          bold = false;
        } else if (code === 1) {
          bold = true;
        } else if (code === 22) {
          bold = false;
        } else if (code in FOREGROUND) {
          role = FOREGROUND[code] ?? "default";
        } else {
          throw new Error(`Unknown SGR code ${String(code)} in ${raw}`);
        }
      }
    }
    push(raw.slice(at));
    return runs;
  });
}

/** The text of output without its colour. */
export function stripAnsi(output: string): string {
  return output.replace(SGR, "");
}
