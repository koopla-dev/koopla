/**
 * One control that pauses every looping animation on the page, for WCAG
 * 2.2.2 (spec §6; ADR-0027 §5). It sets data-motion="paused" on <html>,
 * which the theme's motion-loop utility pauses under, and finishes a
 * terminal session that is still playing. It also pauses loops that are
 * off screen. Nothing is stored: the choice lasts for the page view.
 *
 *   button[data-motion-toggle][aria-pressed=false][hidden]
 *   [data-loops]          a container whose loops pause off screen
 *   [data-terminal]       a session to finish on pause (replay.ts)
 */
import { finishSession } from "./replay.ts";

type Observe = (target: Element, onChange: (onScreen: boolean) => void) => void;

export interface MotionDeps {
  readonly observe: Observe;
}

export function enhanceMotion(
  root: Document = document,
  deps: MotionDeps = { observe: observeOnScreen },
): void {
  const html = root.documentElement;
  for (const button of root.querySelectorAll<HTMLButtonElement>(
    "button[data-motion-toggle]",
  )) {
    button.hidden = false;
    button.addEventListener("click", () => {
      const paused = button.getAttribute("aria-pressed") !== "true";
      for (const b of root.querySelectorAll("button[data-motion-toggle]")) {
        b.setAttribute("aria-pressed", String(paused));
      }
      if (paused) {
        html.dataset["motion"] = "paused";
        for (const terminal of root.querySelectorAll("[data-terminal]")) {
          finishSession(terminal);
        }
      } else {
        delete html.dataset["motion"];
      }
    });
  }
  for (const loops of root.querySelectorAll<HTMLElement>("[data-loops]")) {
    deps.observe(loops, (onScreen) => {
      loops.toggleAttribute("data-offscreen", !onScreen);
    });
  }
}

function observeOnScreen(
  target: Element,
  onChange: (onScreen: boolean) => void,
): void {
  new IntersectionObserver((entries) => {
    for (const entry of entries) onChange(entry.isIntersecting);
  }).observe(target);
}
