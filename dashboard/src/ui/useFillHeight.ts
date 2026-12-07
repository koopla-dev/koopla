import { useLayoutEffect, useState } from "react";

/**
 * Two panes that run to the bottom of the viewport, leaving main's 32px
 * bottom padding, and are never shorter than 480px (Events spec §2, Rules
 * spec §2). Below the wide breakpoint they get no height: the page stacks.
 */
export function useFillHeight(): {
  ref: (el: HTMLDivElement | null) => void;
  style: { height: string } | undefined;
} {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const wide =
        typeof window.matchMedia !== "function" ||
        window.matchMedia("(width >= 780px)").matches;
      if (!wide) {
        setHeight(undefined);
        return;
      }
      const top = el.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(480, Math.round(window.innerHeight - top - 32)));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    const main = el.parentElement;
    if (main) observer?.observe(main);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [el]);
  return {
    ref: setEl,
    style: height === undefined ? undefined : { height: `${String(height)}px` },
  };
}
