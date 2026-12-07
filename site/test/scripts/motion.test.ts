// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { enhanceMotion } from "../../src/scripts/motion.ts";
import { get } from "../support/dom.ts";

let onScreen: (visible: boolean) => void;
const finish = vi.fn();

beforeEach(() => {
  delete document.documentElement.dataset["motion"];
  document.body.innerHTML = `
    <button data-motion-toggle aria-pressed="false" hidden>Pause animations</button>
    <div data-loops></div>
    <div data-terminal></div>`;
  finish.mockClear();
  const terminal = get("[data-terminal]", HTMLElement);
  Object.assign(terminal, {
    getAnimations: () => [
      { effect: { getTiming: () => ({ iterations: 1 }) }, finish },
    ],
  });
  enhanceMotion(document, {
    observe: (_target, onChange) => {
      onScreen = onChange;
    },
  });
});

const toggle = () => get("button", HTMLButtonElement);

describe("enhanceMotion", () => {
  it("shows the control, which is hidden without JS", () => {
    expect(toggle().hidden).toBe(false);
  });

  it("pauses every loop and finishes a playing session, keeping its name", () => {
    toggle().click();
    expect(document.documentElement.dataset["motion"]).toBe("paused");
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(toggle().textContent).toBe("Pause animations");
    expect(finish).toHaveBeenCalled();
  });

  it("plays again when pressed again", () => {
    toggle().click();
    toggle().click();
    expect(document.documentElement.dataset["motion"]).toBeUndefined();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
  });

  it("pauses loops off screen and resumes them on screen", () => {
    const loops = get("[data-loops]", HTMLElement);
    onScreen(false);
    expect(loops.hasAttribute("data-offscreen")).toBe(true);
    onScreen(true);
    expect(loops.hasAttribute("data-offscreen")).toBe(false);
  });

  it("stores nothing", () => {
    toggle().click();
    expect(localStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
});
