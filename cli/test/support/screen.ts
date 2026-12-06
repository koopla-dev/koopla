// Replays what was written through the control sequences the kit may use
// (ADR-0006 §3.2) and returns the final screen, so spinner frames and redrawn
// prompts collapse into their end state. Colour is written the way the
// artboard scripts write it: {g}✓{/} wrote {w}koopla.json{/}.
import stringWidth from "string-width";

const SGR_MARKUP: Readonly<Record<string, string | null>> = {
  "0": null,
  "": null,
  "32": "g",
  "31": "r",
  "33": "y",
  "34": "b",
  "90": "d",
  "1": "w",
};

interface Cell {
  readonly ch: string;
  readonly style: string | null;
}

export interface Screen {
  readonly text: string;
  /** Whether the cursor is visible at the end. */
  readonly cursorVisible: boolean;
}

const segmenter = new Intl.Segmenter();

export function replay(output: string, width = 80): Screen {
  const rows: Cell[][] = [[]];
  let row = 0;
  let col = 0;
  let style: string | null = null;
  let cursorVisible = true;
  const line = (r: number): Cell[] => {
    while (rows.length <= r) rows.push([]);
    const found = rows[r];
    if (found === undefined) throw new Error("unreachable");
    return found;
  };
  // eslint-disable-next-line no-control-regex -- splitting on escape sequences is the point
  const tokens = output.split(/(\u001b\[[0-?]*[ -/]*[@-~]|\r|\n)/u);
  for (const token of tokens) {
    if (token === "") continue;
    if (token === "\n") {
      row += 1;
      col = 0;
      line(row);
      continue;
    }
    if (token === "\r") {
      col = 0;
      continue;
    }
    if (token.startsWith("\u001b[")) {
      const params = token.slice(2, -1);
      const final = token.at(-1);
      const n = Number(params === "" ? "1" : params);
      switch (final) {
        case "m":
          if (!(params in SGR_MARKUP))
            throw new Error(`unexpected SGR ${JSON.stringify(token)}`);
          style = SGR_MARKUP[params] ?? null;
          break;
        case "K":
          if (params === "2") line(row).length = 0;
          else if (params === "" || params === "0")
            line(row).length = Math.min(line(row).length, col);
          else throw new Error(`unexpected erase ${JSON.stringify(token)}`);
          break;
        case "J":
          if (params !== "" && params !== "0")
            throw new Error(`unexpected erase ${JSON.stringify(token)}`);
          line(row).length = Math.min(line(row).length, col);
          rows.length = row + 1;
          break;
        case "A":
          row = Math.max(0, row - n);
          break;
        case "B":
          row += n;
          line(row);
          break;
        case "C":
          col += n;
          break;
        case "D":
          col = Math.max(0, col - n);
          break;
        case "G":
          col = n - 1;
          break;
        case "l":
        case "h":
          if (params !== "?25")
            throw new Error(`unexpected mode ${JSON.stringify(token)}`);
          cursorVisible = final === "h";
          break;
        default:
          throw new Error(
            `unexpected escape sequence ${JSON.stringify(token)}`,
          );
      }
      continue;
    }
    if (token.includes("\u001b"))
      throw new Error(`stray ESC in ${JSON.stringify(token)}`);
    for (const { segment } of segmenter.segment(token)) {
      const w = stringWidth(segment);
      if (col + w > width) {
        row += 1;
        col = 0;
      }
      const cells = line(row);
      while (cells.length < col) cells.push({ ch: " ", style: null });
      cells[col] = { ch: segment, style };
      if (w === 2) cells[col + 1] = { ch: "", style };
      col += w;
    }
  }
  const text = rows
    .map((cells) => markup(cells))
    .join("\n")
    .replace(/\n+$/u, "");
  return { text, cursorVisible };
}

function markup(cells: readonly (Cell | undefined)[]): string {
  let out = "";
  let open: string | null = null;
  for (const cell of cells) {
    const ch = cell?.ch ?? " ";
    const style = cell?.style ?? null;
    if (style !== open) {
      if (open !== null) out += "{/}";
      if (style !== null) out += `{${style}}`;
      open = style;
    }
    out += ch;
  }
  if (open !== null) out += "{/}";
  return out.replace(/ +$/u, "");
}
