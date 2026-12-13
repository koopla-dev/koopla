// The help overlay (spec cli-dev §4.1): centred, 62 cells wide, a heavy
// green frame titled Keys; keys bold in 12 cells, then what they do.
import { drawFrame, t, type Grid } from "../../../kit/index.js";
import { HELP } from "../copy.js";

const WIDTH = 62;
const KEY = 12;

export function drawHelp(grid: Grid): void {
  // The rows, a blank line and "esc close", inside the frame.
  const height = HELP.rows.length + 4;
  const width = Math.min(WIDTH, grid.width);
  const rect = {
    row: Math.max(0, Math.floor((grid.height - height) / 2)),
    col: Math.max(0, Math.floor((grid.width - width) / 2)),
    width,
    height: Math.min(height, grid.height),
  };
  grid.fill(rect);
  const inner = drawFrame(grid, rect, { focused: true, title: HELP.title });
  const col = inner.col + 1;
  const room = Math.max(0, inner.width - 2);
  HELP.rows.forEach(([key, meaning], i) => {
    const row = inner.row + i;
    grid.write(row, col, t.subject(key), { max: Math.min(KEY, room) });
    grid.write(row, col + KEY, meaning, { max: Math.max(0, room - KEY) });
  });
  grid.write(inner.row + HELP.rows.length + 1, col, HELP.close, {
    tone: "detail",
    max: room,
  });
}
