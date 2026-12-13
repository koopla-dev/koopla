import { useLocation, useRouter } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useHubStatus, useStartLive } from "../live/live.js";
import { isPaletteKey, OpenPaletteContext } from "../ui/palette.js";
import { CommandPalette } from "./CommandPalette.js";
import { pageFor, type ShellPage } from "./pages.js";
import { ReconnectBanner } from "./ReconnectBanner.js";
import { Sidebar } from "./Sidebar.js";
import { SignIn } from "./SignIn.js";
import { SkipLink } from "./SkipLink.js";

/** Moves focus to the page's heading, as after a navigation (spec §6). */
function focusHeading(): void {
  document.querySelector<HTMLElement>("main h1")?.focus();
}

/** A path's page: its first segment, "apps" in /apps/shop. */
function pageOf(pathname: string): string {
  return pathname.split("/")[1] ?? "";
}

/** Settings' sections by their path, named as the sub-nav names them. */
const SECTIONS: Readonly<Record<string, string>> = {
  general: "General",
  pairing: "Pairing and tokens",
  members: "Members",
  notifications: "Notifications",
};

/** The item a path names below its page, such as shop in /apps/shop. */
function itemOf(pathname: string): string | undefined {
  const segment = pathname.split("/")[2];
  if (segment === undefined || segment === "") return undefined;
  if (pathname.startsWith("/settings/")) return SECTIONS[segment] ?? segment;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The layout around every page (spec §1): the skip link, the sidebar, and
 * main with the reconnect banner above the page. It owns the command
 * palette, the document title and focus after navigation. While signed out,
 * main shows the sign-in panel in place of the page, at the same URL
 * (BORG-445 sign-in spec §1).
 */
export function Shell({
  pages,
  children,
}: {
  pages: readonly ShellPage[];
  children: ReactNode;
}) {
  useStartLive();
  const router = useRouter();
  const { pathname } = useLocation();
  const status = useHubStatus();
  const hub = status.hub?.name;
  const signedOut = status.phase === "signedOut";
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

  // ⌘K or Ctrl+K opens the palette from anywhere, text fields included.
  // While it is open, the palette handles the key itself, so that it can fade
  // out, or stay open when the key comes during the fade.
  useEffect(() => {
    if (paletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteKey(e)) return;
      e.preventDefault();
      openPalette();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [paletteOpen, openPalette]);

  // The body doesn't scroll behind the open palette.
  useEffect(() => {
    if (!paletteOpen) return;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [paletteOpen]);

  // "Apps · hub · Koopla", or one item of a page first: "shop · Apps · …".
  const item = page && itemOf(pathname);
  useEffect(() => {
    const label = signedOut ? "Sign in" : (page?.label ?? "Page not found");
    document.title = [signedOut ? undefined : item, label, hub, "Koopla"]
      .filter(Boolean)
      .join(" · ");
  }, [item, page, hub, signedOut]);

  // Whether focus was last inside main. When main's content is swapped for
  // the sign-in panel or back, the focused element goes with it, and focus
  // moves to the new h1; focus elsewhere stays (sign-in spec §3, §4).
  const main = useRef<HTMLElement>(null);
  const focusInMain = useRef(false);
  useEffect(() => {
    const inMain = (node: Node | null) =>
      node !== null && (main.current?.contains(node) ?? false);
    // The sign-in field may have taken focus in the same commit as main.
    focusInMain.current = inMain(document.activeElement);
    const onFocus = (e: FocusEvent) => {
      focusInMain.current = inMain(e.target as Node | null);
    };
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("focusin", onFocus);
    };
  }, []);
  const wasSignedOut = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (!status.settled) return;
    const was = wasSignedOut.current;
    wasSignedOut.current = signedOut;
    if (was !== undefined && was !== signedOut && focusInMain.current)
      focusHeading();
  }, [status.settled, signedOut]);

  // Focus moves to the h1 when a client-side navigation changes the page,
  // never on the first load. Inside a page (/apps to /apps/shop, a view, a
  // filter) focus stays on the control that was used (BORG-404 design
  // review). onRendered fires once the new page is in the DOM.
  useEffect(
    () =>
      router.subscribe("onRendered", (e) => {
        if (
          e.fromLocation !== undefined &&
          pageOf(e.fromLocation.pathname) !== pageOf(e.toLocation.pathname)
        )
          focusHeading();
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
          ref={main}
          id="main"
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col gap-20 px-28 pt-22 pb-32 outline-none"
        >
          <ReconnectBanner />
          {/* Nothing until the first attempt settles, so a fresh browser
              goes to sign-in without a page header flashing first. */}
          {status.settled &&
            (signedOut ? (
              <SignIn focusField={!status.sessionEnded} />
            ) : (
              children
            ))}
        </main>
      </div>
      {paletteOpen && <CommandPalette pages={pages} onClose={closePalette} />}
    </OpenPaletteContext>
  );
}
