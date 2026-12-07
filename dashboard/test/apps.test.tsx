// The Apps page (spec §3): filters, the list, Focus and Table, and pairing.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anApp, iso, MIN, NOW, someTraffic, trafficOf } from "./data.js";
import { token } from "./hub-api.js";
import { renderDashboard } from "./render.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const apps = [
  anApp("shop"),
  anApp("invoicer"),
  anApp("crm", {
    presence: { status: "offline", lastSeenAt: iso(NOW - 12 * MIN) },
  }),
  anApp("budget"),
];
const traffic = trafficOf([
  someTraffic("shop", { callsPerMinute: 30 }),
  someTraffic("invoicer", { callsPerMinute: 5 }),
  someTraffic("crm", { callsPerMinute: 0, lastCallAt: iso(NOW - 13 * MIN) }),
  someTraffic("budget", { failingCalls: 2 }),
]);
const scopes = [
  "events:publish",
  "actions:serve",
  "calls:read",
  "calls:write",
  "rules:read",
  "rules:write",
  "tokens:read",
  "manifest:publish",
];
const tokens = [
  token("shop", { scopes }, 1),
  token("invoicer", { scopes: ["events:publish"] }, 2),
  token("invoicer", { scopes: ["actions:serve"] }, 3),
];

const list = () => within(screen.getByRole("region", { name: "App list" }));
const names = () =>
  list()
    .getAllByRole("link")
    .map((l) => l.textContent);

describe("the list and filters", () => {
  it("lists problems first, then busiest, and focuses the first", async () => {
    await renderDashboard({ path: "/apps", apps, traffic, tokens });
    expect(names()).toEqual([
      "crm0/m",
      "budget10/m",
      "shop30/m",
      "invoicer5/m",
    ]);
    expect(
      screen.getByRole("heading", { level: 2, name: "Focus: crm" }),
    ).toBeTruthy();
    expect(screen.getByText("offline · 12 min")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "See its events →" })
        .getAttribute("href"),
    ).toBe("/events?app=crm");
  });

  it("filters by status with the subtitle's figures", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({
      path: "/apps",
      apps,
      traffic,
      tokens,
    });
    const all = screen.getByRole("button", { name: "4 apps" });
    expect(all.getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "1 offline" }));
    expect(router.state.location.search).toEqual({ status: "offline" });
    expect(names()).toEqual(["crm0/m"]);
    await user.click(screen.getByRole("button", { name: "1 failing" }));
    expect(names()).toEqual(["budget10/m"]);
  });

  it("filters by name, and clears back to the input", async () => {
    const user = userEvent.setup();
    await renderDashboard({ path: "/apps", apps, traffic, tokens });
    const input = screen.getByRole("searchbox", { name: "Filter apps" });
    await user.type(input, "zzz");
    expect(screen.getByText('No apps match "zzz".')).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(names()).toHaveLength(4);
    expect(document.activeElement).toBe(input);
  });

  it("marks the open app as current", async () => {
    await renderDashboard({ path: "/apps/shop", apps, traffic, tokens });
    const shop = list().getByRole("link", { name: /^shop/ });
    expect(shop.getAttribute("aria-current")).toBe("page");
    expect(document.title).toBe("shop · Apps · hub.local · Koopla");
  });

  it("keeps focus on a list link chosen with Enter", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({
      path: "/apps",
      apps,
      traffic,
      tokens,
    });
    const shop = list().getByRole("link", { name: /^shop/ });
    shop.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/apps/shop");
    });
    expect(shop.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(shop);
  });

  it("says when no app has the id in the URL", async () => {
    await renderDashboard({ path: "/apps/nope", apps, traffic, tokens });
    expect(
      screen.getByRole("heading", {
        name: 'No app called "nope" on this hub.',
      }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Show all apps" })).toBeTruthy();
  });
});

describe("the views", () => {
  it("moves between Focus, Rule lanes and Table with the arrows", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({
      path: "/apps",
      apps,
      traffic,
      tokens,
    });
    const focus = screen.getByRole("tab", { name: "Focus" });
    expect(focus.getAttribute("aria-selected")).toBe("true");
    focus.focus();
    await user.keyboard("{ArrowRight}");
    expect(router.state.location.search).toEqual({ view: "lanes" });
    await user.keyboard("{ArrowRight}");
    expect(router.state.location.search).toEqual({ view: "table" });
    const table = screen.getByRole("tab", { name: "Table" });
    expect(document.activeElement).toBe(table);
    expect(table.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "Table" })).toBeTruthy();
    await user.keyboard("{Home}");
    expect(router.state.location.search).toEqual({});
  });

  it("shows every app in the table, with scopes from the active tokens", async () => {
    const user = userEvent.setup();
    await renderDashboard({
      path: "/apps?view=table",
      apps: [...apps, anApp("cal")],
      traffic,
      tokens,
    });
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(6);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["APP", "KIND", "SCOPES", "CALLS/MIN", "LAST HOUR"]);
    const invoicer = rows.find((r) => r.textContent.startsWith("invoicer"));
    expect(invoicer?.textContent).toContain("actions:serve");
    expect(invoicer?.textContent).toContain("events:publish");
    const cal = rows.find((r) => r.textContent.startsWith("cal"));
    expect(cal?.textContent).toContain("— not paired");

    const more = within(table).getByRole("button", { name: "+6 more" });
    expect(more.getAttribute("title")).toBe([...scopes].sort().join(", "));
    await user.click(more);
    expect(more.textContent).toBe("Show less");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(more);
  });
});

describe("pairing from Apps", () => {
  it("opens the panel, focuses its heading and returns focus on close", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({
      path: "/apps",
      apps,
      traffic,
      tokens,
    });
    const pair = screen.getByRole("button", { name: "Pair an app" });
    await user.click(pair);
    expect(router.state.location.search).toEqual({ pair: true });
    expect(pair.getAttribute("aria-expanded")).toBe("true");
    const heading = screen.getByRole("heading", { name: "Pair a new app" });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    await user.click(
      screen.getByRole("button", { name: "Close pairing panel" }),
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(pair);
    });
  });

  it("shows No apps yet with the panel on an empty hub", async () => {
    await renderDashboard({ path: "/apps", apps: [] });
    expect(screen.getByRole("heading", { name: "No apps yet" })).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Pair a new app" }),
    ).toBeTruthy();
    // The card is open already: nothing in the header would do anything.
    expect(screen.getByText("0 apps")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pair an app" })).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("button", { name: "0 apps" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Close pairing panel" }),
    ).toBeNull();
  });
});
