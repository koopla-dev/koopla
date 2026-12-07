/**
 * The terminal session's playback (spec §7.4; ADR-0027 §5). CSS plays the
 * session; this script holds it at its first frame until the terminal is
 * half in view, restarts it on Replay, and finishes it when motion is
 * paused. The markup:
 *
 *   [data-terminal]
 *     button[data-replay][hidden]
 */

type Observe = (
  target: Element,
  onChange: (inView: boolean) => void,
) => () => void;

export interface ReplayDeps {
  /** Calls onChange with whether target is half in view, until stopped. */
  readonly observe: Observe;
  /** Whether motion is paused on the page (motion.ts). */
  readonly paused: () => boolean;
}

export function enhanceReplay(
  root: ParentNode = document,
  deps: ReplayDeps = { observe: observeHalf, paused: motionPaused },
): void {
  for (const terminal of root.querySelectorAll<HTMLElement>(
    "[data-terminal]",
  )) {
    const button = terminal.querySelector<HTMLButtonElement>("[data-replay]");
    if (!button) continue;
    button.hidden = false;

    let first = true;
    let watching = true;
    const stop = deps.observe(terminal, (inView) => {
      if (!watching) return;
      if (first) {
        first = false;
        // Already in view on load: the session plays from page load.
        if (inView) end();
        else hold(terminal);
        return;
      }
      if (!inView) return;
      end();
      if (deps.paused()) finishSession(terminal);
      else restart(terminal);
    });
    function end(): void {
      watching = false;
      stop();
    }

    button.addEventListener("click", () => {
      if (watching) end();
      restart(terminal);
    });
  }
}

/** The session's own animations: the entrances, never the cursor's loop. */
function sessionAnimations(terminal: Element): Animation[] {
  if (typeof terminal.getAnimations !== "function") return [];
  return terminal
    .getAnimations({ subtree: true })
    .filter((a) => a.effect?.getTiming().iterations !== Infinity);
}

export function restart(terminal: Element): void {
  for (const animation of sessionAnimations(terminal)) {
    animation.currentTime = 0;
    animation.play();
  }
}

/** Holds the session at its first frame. */
function hold(terminal: Element): void {
  for (const animation of sessionAnimations(terminal)) {
    animation.currentTime = 0;
    animation.pause();
  }
}

/** Jumps the session to its end, so nothing stays half-typed (spec §6). */
export function finishSession(terminal: Element): void {
  for (const animation of sessionAnimations(terminal)) animation.finish();
}

function motionPaused(): boolean {
  return document.documentElement.dataset["motion"] === "paused";
}

function observeHalf(
  target: Element,
  onChange: (inView: boolean) => void,
): () => void {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) onChange(entry.intersectionRatio >= 0.5);
    },
    { threshold: [0, 0.5] },
  );
  observer.observe(target);
  return () => {
    observer.disconnect();
  };
}
