// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { enhanceReplay, finishSession } from "../../src/scripts/replay.ts";
import { get } from "../support/dom.ts";

/** A stand-in for a CSS animation, as getAnimations returns it. */
function fakeAnimation(iterations: number) {
  return {
    currentTime: 500 as number | null,
    effect: { getTiming: () => ({ iterations }) },
    play: vi.fn(),
    pause: vi.fn(),
    finish: vi.fn(),
  };
}

let line: ReturnType<typeof fakeAnimation>;
let cursor: ReturnType<typeof fakeAnimation>;
let report: (inView: boolean) => void;
let stopped: boolean;
let paused: boolean;

beforeEach(() => {
  document.body.innerHTML = `
    <div data-terminal><button data-replay hidden>Replay</button></div>`;
  line = fakeAnimation(1);
  cursor = fakeAnimation(Infinity);
  const terminal = get("[data-terminal]", HTMLElement);
  Object.assign(terminal, { getAnimations: () => [line, cursor] });
  stopped = false;
  paused = false;
  enhanceReplay(document, {
    observe: (_target, onChange) => {
      report = onChange;
      return () => {
        stopped = true;
      };
    },
    paused: () => paused,
  });
});

const replay = () => get("[data-replay]", HTMLButtonElement);

describe("enhanceReplay", () => {
  it("shows Replay, which is hidden without JS", () => {
    expect(replay().hidden).toBe(false);
  });

  it("holds the session at its first frame until it's half in view", () => {
    report(false);
    expect(line.currentTime).toBe(0);
    expect(line.pause).toHaveBeenCalled();
    expect(cursor.pause).not.toHaveBeenCalled();
    report(true);
    expect(line.play).toHaveBeenCalled();
    expect(stopped).toBe(true);
  });

  it("lets a session already in view on load play from load", () => {
    report(true);
    expect(line.pause).not.toHaveBeenCalled();
    expect(line.play).not.toHaveBeenCalled();
    expect(stopped).toBe(true);
  });

  it("jumps to the end instead when motion is paused", () => {
    report(false);
    paused = true;
    report(true);
    expect(line.finish).toHaveBeenCalled();
    expect(line.play).not.toHaveBeenCalled();
  });

  it("restarts the session on Replay, never the cursor's loop", () => {
    report(true);
    replay().click();
    expect(line.currentTime).toBe(0);
    expect(line.play).toHaveBeenCalled();
    expect(cursor.play).not.toHaveBeenCalled();
  });

  it("finishes only the session's own animations", () => {
    finishSession(get("[data-terminal]", HTMLElement));
    expect(line.finish).toHaveBeenCalled();
    expect(cursor.finish).not.toHaveBeenCalled();
  });
});
