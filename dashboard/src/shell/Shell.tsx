import { useLocation, useRouter } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useHubStatus } from "../live/live.js";
import { isMac, OpenPaletteContext } from "../ui/palette.js";
import { CommandPalette } from "./CommandPalette.js";
import { pageFor, type ShellPage } from "./pages.js";
import { ReconnectBanner } from "./ReconnectBanner.js";
import { Sidebar } from "./Sidebar.js";
import { SkipLink } from "./SkipLink.js";

/** Moves focus to the page's heading, as after a navigation (spec §6). */
function focusHeading(): void {
  document.querySelector<HTMLElement>("main h1")?.focus();
}

/**
 * The layout around every page (spec §1): the skip link, the sidebar, and
 * main with the reconnect banner above the page. It owns the command
 * palette, the document title and focus after navigation.
 */
export function Shell({
  pages,
  children,
}: {
  pages: readonly ShellPage[];
  children: ReactNode;
}) {
  const router = useRouter();
  const { pathname } = useLocation();
  const hub = useHubStatus().hub?.name;
  const page = pageFor(pages, pathname);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  const openPalette = useCallback(() => {
    returnFocus.current = document.activeElement as HTMLElement | null;
    setPaletteOpen(true);
  }, []);

  // Where focus goes once the palette has closed: back where it was, or to
  // the heading of the page the palette opened (spec §4). It moves in an
  // effect, after React has removed inert from the app.
  const focusAfterClose = useRef<"restore" | "heading" | undefined>(undefined);
  const closePalette = useCallback((restore: boolean) => {
    focusAfterClose.current = restore ? "restore" : "heading";
    setPaletteOpen(false);
  }, []);
  useEffect(() => {
    if (paletteOpen || focusAfterClose.current === undefined) return;
    if (focusAfterClose.current === "restore") returnFocus.current?.focus();
    else focusHeading();
    focusAfterClose.current = undefined;
  }, [paletteOpen]);

  // ⌘K or Ctrl+K toggles the palette from anywhere, text fields included.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac() ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") {
        return;
      }
      e.preventDefault();
      if (paletteOpen) closePalette(true);
      else openPalette();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [paletteOpen, openPalette, closePalette]);

  // The body doesn't scroll behind the open palette.
  useEffect(() => {
    if (!paletteOpen) return;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [paletteOpen]);

  useEffect(() => {
    document.title = [page?.label ?? "Page not found", hub, "Koopla"]
      .filter(Boolean)
      .join(" · ");
  }, [page, hub]);

  // Focus moves to the h1 after each client-side navigation, never on the
  // first load. onRendered fires once the new page is in the DOM.
  useEffect(
    () =>
      router.subscribe("onRendered", (e) => {
        if (e.fromLocation !== undefined && e.pathChanged) focusHeading();
      }),
    [router],
  );

  return (
    <OpenPaletteContext value={openPalette}>
      <div
        inert={paletteOpen}
        className="flex min-h-screen flex-col bg-bg-canvas font-sans text-text-primary antialiased wide:flex-row"
      >
        <SkipLink />
        <Sidebar pages={pages} />
        <main
          id="main"
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col gap-20 px-28 pt-22 pb-32 outline-none"
        >
          <ReconnectBanner />
          {children}
        </main>
      </div>
      {paletteOpen && <CommandPalette pages={pages} onClose={closePalette} />}
    </OpenPaletteContext>
  );
}
