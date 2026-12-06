// Every artboard on the canvas has a rendered PNG at its board size, and
// design/README.md lists it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canvas } from "./canvas.js";

const designDir = new URL("../", import.meta.url);
const images = JSON.parse(
  readFileSync(new URL("artboards.json", designDir), "utf8"),
) as Record<string, string>;
const readme = readFileSync(new URL("README.md", designDir), "utf8");

const PNG_SIGNATURE = "89504e470d0a1a0a";

function pngSize(path: string): { w: number; h: number } {
  const bytes = readFileSync(new URL(path, designDir));
  expect(bytes.subarray(0, 8).toString("hex"), `${path} is a PNG`).toBe(
    PNG_SIGNATURE,
  );
  return { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) };
}

describe("artboards", () => {
  it("maps every board on the canvas to an image, and nothing else", () => {
    expect(Object.keys(images).sort()).toEqual([...canvas.order].sort());
  });

  it.each(canvas.order)("%s is rendered at its board size", (file) => {
    const board = canvas.boards[file];
    const image = images[file];
    expect(board).toBeDefined();
    expect(image).toBeDefined();
    if (!board || !image) return;
    expect(pngSize(image)).toEqual({ w: board.w, h: board.h });
  });

  it.each(canvas.order)("%s is listed in design/README.md", (file) => {
    expect(readme).toContain(`source/${file}`);
    expect(readme).toContain(images[file] ?? "missing image");
  });
});
