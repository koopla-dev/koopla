// The README's demo: a terminal that plays the transcript of a real run once
// and stops on its last frame (design/specs/readme.md §4). Every element's
// static style is the last frame, and CSS animations only hide what isn't
// on screen yet or any more, so reduced motion shows the last frame at once.
import type { Theme } from "../tokens.ts";
import { parseAnsi, type Line, type Role } from "./ansi.ts";
import { embed, measure } from "./fonts.ts";
import { paletteOf, type Palette } from "./palette.ts";
import { esc, fontStack, REDUCED_MOTION, svgDocument } from "./svg.ts";

/** One command and what it printed, as e2e/readme/capture.ts writes it. */
export interface Scene {
  readonly command: string;
  readonly output: string;
}

export interface Transcript {
  readonly scenes: readonly Scene[];
}

export const DEMO_ALT =
  "Terminal recording. A rule connects the shop's order.paid event to the invoicer's create_invoice action, and koopla rules apply checks and applies it. Then the invoicer's next version drops currency, and koopla test fails: one breaking change, and the rule invoice-on-order would break. The same steps are written out below.";

// The window, as the board's code blocks (§4.2), in px.
const WIDTH = 860;
const RADIUS = 12;
const HEADER = 36;
const PAD = { x: 16, y: 14 } as const;
const FONT_SIZE = 13;
const ROW = FONT_SIZE * 1.75;
const LABEL = { text: "terminal", size: 12 } as const;
export const MAX_COLUMNS = 80;
export const MAX_ROWS = 22;

// The timing (§4.2), in seconds.
const TYPE_PAUSE = 0.4;
const CHARS_PER_SECOND = 40;
/** From the last typed character to the first line of output. */
const RUN_PAUSE = 0.3;
const LINE_GAP = 0.04;
const HOLD = 2;

/** The rows a scene takes: its prompt, then its output. */
export function rowsOf(scene: Scene): Line[] {
  const output = parseAnsi(scene.output.replace(/\n$/u, ""));
  return [
    [
      { text: "$ ", role: "dim", bold: false },
      { text: scene.command, role: "default", bold: false },
    ],
    ...output,
  ];
}

interface Timed {
  readonly start: number;
  readonly typeAt: number;
  readonly lineAt: readonly number[];
  readonly end: number;
}

/** When each scene starts, types, prints each line and ends. */
export function schedule(scenes: readonly Scene[]): Timed[] {
  let t = 0;
  return scenes.map((scene, i) => {
    const start = t;
    const typeAt = start + TYPE_PAUSE;
    const typed = typeAt + Array.from(scene.command).length / CHARS_PER_SECOND;
    const output = rowsOf(scene).length - 1;
    const lineAt = Array.from(
      { length: output },
      (_, n) => typed + RUN_PAUSE + n * LINE_GAP,
    );
    const shown = lineAt.at(-1) ?? typed;
    const end = i === scenes.length - 1 ? shown : shown + HOLD;
    t = end;
    return { start, typeAt, lineAt, end };
  });
}

/** How long the demo plays, in seconds: tests hold it to 20. */
export function demoSeconds(transcript: Transcript): number {
  return schedule(transcript.scenes).at(-1)?.end ?? 0;
}

const s = (seconds: number) => `${String(Math.round(seconds * 100) / 100)}s`;
const px = (n: number) => String(Math.round(n * 100) / 100);

const ROLE_COLOUR: Readonly<Record<Role, keyof Palette>> = {
  default: "primary",
  // text.subtle, not terminal.bright-black: that is under 4.5:1 on bg.inset.
  dim: "subtle",
  green: "accent",
  red: "danger",
  yellow: "warning",
  blue: "info",
  // git's hunk headers; the tokens have no cyan, and info is the nearest.
  cyan: "info",
};

interface Piece {
  readonly column: number;
  readonly text: string;
  readonly role: Role;
  readonly bold: boolean;
}

/**
 * Splits a line into pieces, each placed at its own column, so that a glyph
 * the embedded font lacks, which falls back to another font of another
 * width, can't push the rest of the line out of its column.
 */
function piecesOf(line: Line, covered: Set<number>): Piece[] {
  const pieces: Piece[] = [];
  let column = 0;
  for (const run of line) {
    let text = "";
    let from = column;
    const flush = () => {
      if (text.trim() !== "") {
        pieces.push({ column: from, text, role: run.role, bold: run.bold });
      }
      text = "";
    };
    for (const char of run.text) {
      const own = !covered.has(char.codePointAt(0) ?? 0) && char !== " ";
      if (own || text === "") {
        flush();
        from = column;
      }
      text += char;
      column += 1;
      if (own) flush();
    }
    flush();
  }
  return pieces;
}

export async function demo(
  name: Theme,
  transcript: Transcript,
): Promise<string> {
  const p = paletteOf(name);
  const scenes = transcript.scenes;
  const rows = scenes.map(rowsOf);
  const height = Math.ceil(
    HEADER + PAD.y * 2 + ROW * Math.max(...rows.map((r) => r.length)),
  );
  const all = rows.flat();
  const text = (bold: boolean) =>
    all
      .flat()
      .filter((r) => r.bold === bold)
      .map((r) => r.text)
      .join("");
  const regular = await embed(
    "geist-mono",
    "Geist Mono",
    400,
    text(false) + LABEL.text,
  );
  const bold = await embed("geist-mono", "Geist Mono", 700, text(true));
  const advance = await measure("geist-mono", 400, FONT_SIZE, "0");
  const mono = fontStack("mono", ["SFMono-Regular", "Menlo", "Consolas"]);
  const timed = schedule(scenes);

  const style = [
    regular.css,
    bold.css,
    `text{font-family:${mono};font-size:${String(FONT_SIZE)}px;white-space:pre;dominant-baseline:central}`,
    ...Object.entries(ROLE_COLOUR).map(
      ([role, colour]) => `.${role}{fill:${p[colour]}}`,
    ),
    `.b{font-weight:700}`,
    `.l{font-size:${String(LABEL.size)}px;fill:${p.muted}}`,
    `.s{opacity:0}`,
    `.c{fill:${p.inset};transform-box:fill-box;transform-origin:right;opacity:0}`,
    // h: hidden until it ends. v: visible while it runs. t: the typing cover.
    `@keyframes h{from,to{opacity:0}}`,
    `@keyframes v{from,to{opacity:1}}`,
    `@keyframes t{from{transform:scaleX(1);opacity:1}to{transform:scaleX(0);opacity:1}}`,
    REDUCED_MOTION,
  ].join("");

  const bodyTop = HEADER + PAD.y;
  const groups = rows.map((lines, i) => {
    const time = timed[i];
    if (time === undefined) throw new Error(`scene ${String(i)} has no time`);
    const last = i === rows.length - 1;
    const group = last
      ? `<g style="animation:h ${s(time.start)}">`
      : `<g class="s" style="animation:v ${s(time.end - time.start)} ${s(time.start)}">`;
    const out = lines.map((line, row) => {
      const y = bodyTop + ROW * row + ROW / 2;
      const at = row === 0 ? time.start : (time.lineAt[row - 1] ?? time.start);
      const tspans = piecesOf(line, regular.covered)
        .map((piece) => {
          const cls = piece.bold ? `${piece.role} b` : piece.role;
          return `<tspan class="${cls}" x="${px(PAD.x + piece.column * advance)}">${esc(piece.text)}</tspan>`;
        })
        .join("");
      if (tspans === "") return "";
      return `<text y="${px(y)}" style="animation:h ${s(at)}">${tspans}</text>`;
    });
    const command = scenes[i]?.command ?? "";
    const chars = Array.from(command).length;
    const cover = `<rect class="c" x="${px(PAD.x + 2 * advance)}" y="${px(bodyTop)}" width="${px(chars * advance)}" height="${px(ROW)}" style="animation:t ${s(chars / CHARS_PER_SECOND)} steps(${String(chars)},end) ${s(time.typeAt)} backwards"/>`;
    return [group, ...out.filter((l) => l !== ""), cover, `</g>`].join("\n");
  });

  const body = [
    `<defs><clipPath id="w"><rect width="${String(WIDTH)}" height="${px(height)}" rx="${String(RADIUS)}"/></clipPath></defs>`,
    `<g clip-path="url(#w)">`,
    `<rect width="${String(WIDTH)}" height="${px(height)}" fill="${p.inset}"/>`,
    `<rect width="${String(WIDTH)}" height="${String(HEADER)}" fill="${p.surface}"/>`,
    `<path d="M0 ${px(HEADER - 0.5)}H${String(WIDTH)}" stroke="${p.row}"/>`,
    `<text class="l" x="${String(PAD.x)}" y="${String(HEADER / 2)}">${LABEL.text}</text>`,
    ...groups,
    `</g>`,
    `<rect x=".5" y=".5" width="${String(WIDTH - 1)}" height="${px(height - 1)}" rx="${String(RADIUS - 0.5)}" fill="none" stroke="${p.border}"/>`,
  ].join("\n");

  return svgDocument({
    width: WIDTH,
    height,
    title: DEMO_ALT,
    style,
    body,
  });
}
