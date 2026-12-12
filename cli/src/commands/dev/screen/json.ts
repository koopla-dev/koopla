// A JSON body as lines (spec cli-dev §7.1): pretty-printed with a 2-space
// indent, keys bold, everything else in the default colour. A line wider
// than the pane wraps at its edge and continues at its own indent plus 2.
// Over 200 KB a body shows its first 500 lines and its size.
import { t, type Text } from "../../../kit/index.js";
import { bodyCut } from "../copy.js";
import type { Line } from "./lines.js";
import { joined } from "./text.js";

/** A body larger than this, in bytes, is cut (spec §7.1). */
export const BODY_LIMIT = 200_000;
/** How many lines a cut body shows. */
export const BODY_LINES = 500;

const encoder = new TextEncoder();
const memo = new WeakMap<object, Map<number, readonly Line[]>>();

/** The body's lines at an indent. The same object gives the same lines. */
export function jsonLines(value: unknown, indent: number): readonly Line[] {
  if (typeof value !== "object" || value === null)
    return linesOf(value, indent);
  let byIndent = memo.get(value);
  if (byIndent === undefined) {
    byIndent = new Map();
    memo.set(value, byIndent);
  }
  const known = byIndent.get(indent);
  if (known !== undefined) return known;
  const lines = linesOf(value, indent);
  byIndent.set(indent, lines);
  return lines;
}

function linesOf(value: unknown, indent: number): readonly Line[] {
  const bytes = encoder.encode(stringify(value)).length;
  const cut = bytes > BODY_LIMIT;
  const lines: Line[] = [];
  for (const line of pretty(value, null, 0, false)) {
    if (cut && lines.length === BODY_LINES) break;
    lines.push({
      text: line.text,
      indent: indent + line.depth * 2,
      edge: true,
    });
  }
  if (cut) lines.push({ text: joined(bodyCut(bytes)), indent, tone: "detail" });
  return lines;
}

interface JsonLine {
  readonly depth: number;
  readonly text: Text;
}

/** The lines of one value, lazily, so a cut body stops early. */
function* pretty(
  value: unknown,
  key: string | null,
  depth: number,
  comma: boolean,
): Generator<JsonLine> {
  const head: Text[] =
    key === null ? [] : [t.subject(JSON.stringify(key)), ": "];
  const end = comma ? "," : "";
  const line = (...text: Text[]): JsonLine => ({
    depth,
    text: [...head, ...text].flat(),
  });
  if (Array.isArray(value)) {
    if (value.length === 0) {
      yield line(`[]${end}`);
      return;
    }
    yield line("[");
    for (const [i, item] of value.entries())
      yield* pretty(item, null, depth + 1, i < value.length - 1);
    yield { depth, text: `]${end}` };
    return;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      yield line(`{}${end}`);
      return;
    }
    yield line("{");
    for (const [i, [k, v]] of entries.entries())
      yield* pretty(v, k, depth + 1, i < entries.length - 1);
    yield { depth, text: `}${end}` };
    return;
  }
  yield line(`${stringify(value)}${end}`);
}

/** JSON text for any value: undefined, which JSON lacks, as null. */
function stringify(value: unknown): string {
  return value === undefined ? "null" : JSON.stringify(value);
}
