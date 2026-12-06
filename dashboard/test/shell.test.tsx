// The shell around every page (spec §1–§3, §6, §7): nav, title, focus after
// navigation, the hub card and the reconnect banner.
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app, hub, renderDashboard } from "./render.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const nav = () => screen.getByRole("navigation", { name: "Main" });
const current = () =>
  within(nav())
    .queryAllByRole("link")
    .filter((l) => l.getAttribute("aria-current") === "page")
    .map((l) => l.textContent);

describe("the nav", () => {
  it("lists the seven pages in order", async () => {
    await renderDashboard();
    const links = within(nav()).getAllByRole("link");
    const names = [
      "Overview",
      "Apps, 0 apps",
      "Rules",
      "Events",
      "Contracts",
      "Audit log",
      "Settings",
    ];
    expect(links).toHaveLength(names.length);
    names.forEach((name, i) => {
      expect(within(nav()).getByRole("link", { name })).toBe(links[i]);
    });
  });

  it.each([
    ["/", "Overview"],
    ["/apps", "Apps"],
    ["/apps?q=shop", "Apps"],
    ["/apps/shop", "Apps"],
    ["/rules", "Rules"],
    ["/events", "Events"],
    ["/contracts", "Contracts"],
    ["/audit", "Audit log"],
    ["/settings", "Settings"],
  ])("marks %s's page current", async (path, label) => {
    await renderDashboard({ path });
    expect(current()).toEqual([expect.stringMatching(new RegExp(`^${label}`))]);
  });

  it("marks nothing current on an unknown page, which says where you are", async () => {
    await renderDashboard({ path: "/nope" });
    expect(current()).toEqual([]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Page not found.",
    );
    expect(
      screen.getByText(
        /There's nothing at \/nope\. Pick a page on the left or press Ctrl\+K\./,
      ),
    ).toBeTruthy();
  });

  it("counts apps up to 999, then 999+, and shows no count while loading", async () => {
    const apps = (n: number) =>
      Array.from({ length: n }, (_, i) => app(`app-${String(i)}`));
    const visible = (link: HTMLElement) =>
      link.querySelector("span[aria-hidden=true]")?.textContent;
    const { unmount } = await renderDashboard({ apps: apps(3) });
    expect(
      visible(within(nav()).getByRole("link", { name: "Apps, 3 apps" })),
    ).toBe("3");
    unmount();
    const one = await renderDashboard({ apps: apps(1) });
    expect(
      within(nav()).getByRole("link", { name: "Apps, 1 app" }),
    ).toBeTruthy();
    one.unmount();
    const big = await renderDashboard({ apps: apps(1000) });
    expect(
      visible(within(nav()).getByRole("link", { name: "Apps, 1000 apps" })),
    ).toBe("999+");
    big.unmount();
    await renderDashboard({ apps: "loading" });
    expect(within(nav()).getByRole("link", { name: "Apps" })).toBeTruthy();
  });

  // Screen readers say "Apps, 5 apps", never "Apps5" (spec §2).
  it("names the count in words and hides the digits from screen readers", async () => {
    await renderDashboard({ apps: [app("a"), app("b")] });
    const link = within(nav()).getByRole("link", { name: "Apps, 2 apps" });
    expect(link.querySelector("span[aria-hidden=true]")?.textContent).toBe("2");
    expect(link.querySelector(".sr-only")?.textContent).toBe(", 2 apps");
  });
});

describe("each page", () => {
  it.each([
    ["/rules", "Rules"],
    ["/audit", "Audit log"],
  ])("%s is a placeholder titled for the hub", async (path, title) => {
    await renderDashboard({ path });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(title);
    expect(screen.getByText(`${title} for hub.local.`)).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Nothing here yet" }),
    ).toBeTruthy();
    expect(document.title).toBe(`${title} · hub.local · Koopla`);
  });

  it("has exactly one h1 and the landmarks", async () => {
    await renderDashboard();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("main")).toBeTruthy();
  });
});

describe("focus", () => {
  it("starts on the skip link, which goes to main", async () => {
    const user = userEvent.setup();
    await renderDashboard();
    await user.tab();
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(document.activeElement).toBe(skip);
    expect(skip.getAttribute("href")).toBe("#main");
  });

  // not-sr-only resets padding, so the padding is set again on focus, after
  // it. e2e/run.ts measures the computed padding in Chrome.
  it("keeps the skip link's padding when it shows on focus", async () => {
    await renderDashboard();
    const classes = screen
      .getByRole("link", { name: "Skip to content" })
      .className.split(" ");
    expect(classes).toEqual(
      expect.arrayContaining([
        "focus:not-sr-only",
        "focus:px-12",
        "focus:py-8",
      ]),
    );
  });

  it("moves to the h1 after a navigation, not on the first load", async () => {
    const user = userEvent.setup();
    await renderDashboard();
    expect(document.activeElement).toBe(document.body);

    await user.click(within(nav()).getByRole("link", { name: "Rules" }));
    const h1 = await screen.findByRole("heading", { level: 1, name: "Rules" });
    expect(document.activeElement).toBe(h1);
    expect(document.title).toBe("Rules · hub.local · Koopla");
  });
});

describe("the hub card", () => {
  const card = () => screen.getByRole("group", { name: /^hub\.local|^Hub/ });

  it.each([
    [{}, "hub.local, online, self-hosted, v0.1.0", "self-hosted · v0.1.0"],
    [
      { hub: { ...hub, version: "dev" } },
      "hub.local, online, self-hosted, dev",
      "self-hosted · dev",
    ],
    [
      { hub: { ...hub, health: { status: "degraded" as const, checks: [] } } },
      "hub.local, degraded",
      "Degraded · see Settings",
    ],
    [
      { phase: "reconnecting" as const },
      "hub.local, reconnecting",
      "Reconnecting…",
    ],
    [
      {
        phase: "lost" as const,
        downSince: new Date(2026, 11, 6, 14, 27).getTime(),
      },
      "hub.local, offline since 14:27",
      "Offline since 14:27",
    ],
  ])("states %o", async (status, name, line) => {
    await renderDashboard({ status });
    expect(card().getAttribute("aria-label")).toBe(name);
    expect(within(card()).getByText(line)).toBeTruthy();
  });

  it("says Connecting before the hub has answered, under a placeholder name", async () => {
    await renderDashboard({ status: { phase: "connecting", hub: undefined } });
    expect(card().getAttribute("aria-label")).toBe("Hub, connecting");
    expect(within(card()).getByText("Connecting…")).toBeTruthy();
  });
});

describe("the reconnect banner", () => {
  it("is hidden while online", async () => {
    await renderDashboard();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(
      screen.getAllByRole("status").every((s) => s.textContent === ""),
    ).toBe(true);
  });

  it("shows reconnecting with the next try, and retries on demand", async () => {
    const user = userEvent.setup();
    const { live } = await renderDashboard();
    live.set({ phase: "reconnecting", nextAttemptAt: Date.now() + 4000 });
    expect(screen.getByText("Reconnecting to hub.local…")).toBeTruthy();
    expect(screen.getByText(/Live updates are paused\./)).toBeTruthy();
    expect(
      screen.getByText(/Next try in [34] s\./).getAttribute("aria-hidden"),
    ).toBe("true");
    expect(
      screen.getByText("Reconnecting to hub.local", {
        selector: "[role=status]",
      }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry now" }));
    expect(live.retryNow).toHaveBeenCalledOnce();
    live.set({ attempting: true });
    const retrying = screen.getByRole("button", { name: "Retrying…" });
    expect((retrying as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows lost with the last update, and alerts once", async () => {
    const { live } = await renderDashboard();
    live.set({
      phase: "lost",
      lastReceivedAt: new Date(2026, 11, 6, 14, 27, 46).getTime(),
    });
    expect(
      screen.getByText("Lost connection to hub.local.", { selector: "p span" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /What you see may be out of date\. Last update 14:27:46\./,
      ),
    ).toBeTruthy();
    // Overview's pairing card keeps an empty alert for its errors.
    const alerts = screen
      .getAllByRole("alert")
      .map((a) => a.textContent)
      .filter((t) => t !== "");
    expect(alerts).toEqual(["Lost connection to hub.local."]);
    expect(screen.getByRole("button", { name: "Retry now" })).toBeTruthy();
  });

  it("says you're offline, with no button", async () => {
    const { live } = await renderDashboard();
    live.set({ phase: "lost", browserOffline: true });
    expect(screen.getByText("You're offline.")).toBeTruthy();
    expect(
      screen.getByText("Koopla reconnects when your network is back."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  it("says Back online after a problem", async () => {
    const { live } = await renderDashboard();
    live.set({ phase: "reconnecting" });
    live.set({ phase: "online", restored: true });
    expect(screen.getByText("Back online.")).toBeTruthy();
    expect(
      screen.getByText("Back online", { selector: "[role=status]" }),
    ).toBeTruthy();
  });

  it("sits first in main, above the page header", async () => {
    const { live } = await renderDashboard();
    live.set({ phase: "reconnecting" });
    const main = screen.getByRole("main");
    const banner = screen.getByText("Reconnecting to hub.local…");
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(main.contains(banner)).toBe(true);
    expect(
      banner.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
