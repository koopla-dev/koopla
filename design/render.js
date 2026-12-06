// Renders every artboard in design/source to the PNG that artboards.json names,
// at the board size from canvas.json. Run it after re-exporting the canvas:
//
//   node design/render.js            all boards
//   node design/render.js Rules      boards whose file name contains "Rules"
//
// Needs Google Chrome or Chromium. Set CHROME to its path if it is not found.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const canvas = JSON.parse(
  readFileSync(join(here, "source", "canvas.json"), "utf8"),
);
const images = JSON.parse(readFileSync(join(here, "artboards.json"), "utf8"));

// Long enough for fonts to load and for the live boards' timers to tick a few
// times, as they would on the canvas. ?settle (support.js) ends the entrance
// animations, so the screenshot never depends on this timing.
const SETTLE_MS = 6000;

function findChrome() {
  const candidates = [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) {
    throw new Error("Chrome not found. Set CHROME to its executable path.");
  }
  return found;
}

const chrome = findChrome();
const filter = process.argv[2] ?? "";
const profile = mkdtempSync(join(tmpdir(), "koopla-render-"));

try {
  for (const file of canvas.order) {
    if (!file.includes(filter)) continue;
    const board = canvas.boards[file];
    const image = images[file];
    if (!image) throw new Error(`${file} has no entry in artboards.json`);

    const out = join(here, image);
    mkdirSync(dirname(out), { recursive: true });
    const result = spawnSync(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        `--user-data-dir=${profile}`,
        `--window-size=${String(board.w)},${String(board.h)}`,
        `--virtual-time-budget=${String(SETTLE_MS)}`,
        `--screenshot=${out}`,
        `${pathToFileURL(join(here, "source", file)).href}?settle`,
      ],
      { encoding: "utf8" },
    );
    if (result.status !== 0 || !existsSync(out)) {
      throw new Error(`Rendering ${file} failed:\n${result.stderr}`);
    }
    console.log(
      `${file} → design/${image} (${String(board.w)}×${String(board.h)})`,
    );
  }
} finally {
  rmSync(profile, { recursive: true, force: true });
}
