import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anApp, iso, MIN, NOW, someTraffic, trafficOf } from "./data.js";
import {
  event,
  eventId,
  retryingDelivery,
  schemaMismatch,
} from "./events-data.js";
import { FakeEventsApi } from "./hub-api.js";
import { spoken } from "./layout.js";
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

// jsdom has no container queries, so both the wide chips and the narrow
// list render; queries go through the chips' group.
const chips = () => within(screen.getByRole("group", { name: "Apps" }));

/** The canvas's 8 apps: one offline 12 min, one failing. */
function eight() {
  const ids = [
    "shop",
    "invoicer",
    "notes",
    "crm",
    "mailer",
    "budget",
    "stock",
    "cal",
  ];
  const apps = ids.map((id) =>
    id === "crm"
      ? anApp(id, {
          presence: { status: "offline", lastSeenAt: iso(NOW - 12 * MIN) },
        })
      : anApp(id),
  );
  const traffic = trafficOf(
    ids.map((id) =>
      id === "budget"
        ? someTraffic(id, {
            failingCalls: 3,
            lastFailure: {
              action: "add_row",
              outcome: "output_invalid",
              at: iso(NOW - 2 * MIN),
            },
          })
        : someTraffic(id, { callsPerMinute: ids.indexOf(id) + 1 }),
    ),
  );
  return { apps, traffic };
}

describe("Overview with 2–8 apps (spec §2a)", () => {
  it("shows the stat cards, the chips and the app that needs attention most", async () => {
    await renderDashboard({ ...eight(), tokens: [] });
    expect(
      screen.getByText("Everything connected to hub.local, live."),
    ).toBeTruthy();
    expect(screen.getByText("Hub online")).toBeTruthy();
    expect(screen.getByText("crm offline · 12 min")).toBeTruthy();
    const attention = screen.getByRole("link", {
      name: "Needs attention: 2, 1 app offline, 1 app failing calls. Show them",
    });
    expect(attention.getAttribute("href")).toBe("/apps?status=problems");

    expect(chips().getAllByRole("button")).toHaveLength(8);
    const crm = chips().getByRole("button", { name: "crm, offline 12 min" });
    expect(crm.getAttribute("aria-pressed")).toBe("true");
    expect(
      chips().getByRole("button", { name: "budget, 3 failing calls" }),
    ).toBeTruthy();
    // Problems first, then busiest: crm is ranked first and picked.
    expect(screen.getByRole("heading", { level: 2, name: "crm" })).toBeTruthy();
    expect(
      screen.getByText(/Shown first because it needs attention most/),
    ).toBeTruthy();
    expect(screen.getByText("Offline for 12 min")).toBeTruthy();
  });

  it("switches the app panel to a picked chip, and keeps it in the URL", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({ ...eight(), tokens: [] });
    await user.click(
      chips().getByRole("button", { name: "budget, 3 failing calls" }),
    );
    expect(router.state.location.search).toEqual({ app: "budget" });
    expect(
      screen.getByText(
        "Picked by you. Click another app in the graph to switch.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("✕ 3 calls failed in the last 15 min"),
    ).toBeTruthy();
    expect(
      screen.getByText("Last: add_row · schema · 2 min ago."),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "See the failing calls →" })
        .getAttribute("href"),
    ).toBe("/events?app=budget&status=problems");
    expect(
      screen
        .getByRole("link", { name: "See its events →" })
        .getAttribute("href"),
    ).toBe("/events?app=budget");
  });

  it("nudges a newly paired app without counting it as attention", async () => {
    await renderDashboard({
      apps: [
        anApp("shop"),
        anApp("notes", { firstSeenAt: iso(NOW - 3 * MIN) }),
      ],
      traffic: trafficOf([
        someTraffic("shop"),
        someTraffic("notes", { lastCallAt: null }),
      ]),
    });
    expect(
      chips().getByRole("button", { name: "notes, paired 3 min ago" }),
    ).toBeTruthy();
    expect(screen.getByText("Nothing needs you right now")).toBeTruthy();
    expect(screen.getByText("All online")).toBeTruthy();
  });

  it("shows chips' states in short, and in full in their names", async () => {
    await renderDashboard({ ...eight(), tokens: [] });
    const budget = chips().getByRole("button", {
      name: "budget, 3 failing calls",
    });
    expect(budget.textContent).toBe("budget 3 failing");
  });

  it("shows No apps yet with the pairing panel at 0 apps", async () => {
    await renderDashboard({ apps: [] });
    expect(screen.getByRole("heading", { name: "No apps yet" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Create pairing code" }),
    ).toBeTruthy();
  });

  it("offers a Retry when apps fail to load", async () => {
    await renderDashboard({ apps: new Error("down") });
    expect(
      await screen.findByRole(
        "heading",
        { name: "Couldn't load apps." },
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("Overview with 9+ apps (spec §2b)", () => {
  const groups = ["Finance", "Sales", "Ops"];
  const apps = Array.from({ length: 12 }, (_, i) =>
    anApp(`app-${String(i).padStart(2, "0")}`, {
      group: groups[i % 3] ?? "Ops",
      ...(i === 4 && {
        presence: {
          status: "offline" as const,
          lastSeenAt: iso(NOW - 3 * MIN),
        },
      }),
    }),
  );

  it("groups the apps in clusters, with full names for screen readers", async () => {
    await renderDashboard({
      apps,
      traffic: trafficOf(apps.map((a) => someTraffic(a.app))),
    });
    expect(screen.getByText("12 apps in 3 groups, live.")).toBeTruthy();
    const sales = screen.getByRole("button", {
      name: "Sales, 4 apps, 40 calls per minute, 1 offline",
    });
    // The cluster with the most attention is selected.
    expect(sales.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("heading", { level: 2, name: "Sales" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Finance, 4 apps, 40 calls per minute, all healthy",
      }),
    ).toBeTruthy();
    // The summary's parts don't overlap: they add up to the bar.
    expect(screen.getByText("4 apps · 3 online · 1 offline")).toBeTruthy();
    expect(screen.getAllByText("4 apps, all healthy")).toHaveLength(2);
    const needs = screen.getByRole("region", { name: "Needs attention" });
    expect(within(needs).getByText("app-04 is offline")).toBeTruthy();
    expect(within(needs).getByText("Sales · 3 min")).toBeTruthy();
  });

  it("names the Other cluster in short, and its groups in full", async () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      anApp(`solo-${String(i)}`, { group: `G${String(i)}` }),
    );
    await renderDashboard({
      apps: many,
      traffic: trafficOf(many.map((a) => someTraffic(a.app))),
    });
    const other = screen.getByRole("button", {
      name: /^Other \(4 groups\), 4 apps, /,
    });
    expect(other.textContent).toBe("Other");
    expect(screen.getAllByText("1 app, all healthy")).toHaveLength(5);
  });

  it("titles each dot, and a click on the dots picks the cluster", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({
      apps,
      traffic: trafficOf(apps.map((a) => someTraffic(a.app))),
    });
    const dot = screen.getByTitle("app-02 · online");
    await user.click(dot);
    expect(router.state.location.search).toEqual({ group: "Ops" });
  });

  it("opens a cluster's apps in the group panel", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({ apps });
    await user.click(screen.getByRole("button", { name: /^Ops, / }));
    expect(router.state.location.search).toEqual({ group: "Ops" });
    expect(
      screen
        .getByRole("link", { name: "Open Ops in Apps →" })
        .getAttribute("href"),
    ).toBe("/apps?group=Ops");
  });
});

describe("the event panels (spec §8)", () => {
  /** Ten events, the newest a failed one and the one before retrying. */
  function feed() {
    const hub = new FakeEventsApi();
    hub.events = [
      ...Array.from({ length: 8 }, (_, i) => event(i + 1)),
      event(9, {
        app: "notes",
        event: "note.saved",
        status: "retrying",
        deliveries: [retryingDelivery()],
      }),
      event(10, {
        app: "invoicer",
        event: "invoice.created",
        status: "failed",
        deliveries: [schemaMismatch()],
      }),
    ];
    return hub;
  }
  const lines = (panel: HTMLElement) =>
    within(panel)
      .getAllByRole("link")
      .filter((l) => l.getAttribute("href")?.includes("event="));

  it("shows the newest 8 calls in Event stream, each linked to its event", async () => {
    const hub = feed();
    await renderDashboard({ ...eight(), tokens: [], api: hub.handle });
    const stream = screen.getByRole("region", { name: "Event stream" });
    await waitFor(() => {
      expect(lines(stream)).toHaveLength(8);
    });
    const [first, second] = lines(stream);
    expect(spoken(first)).toMatch(
      /, invoicer\.invoice\.created to budget\.add_row, failed: schema mismatch$/,
    );
    expect(first?.getAttribute("href")).toBe(`/events?event=${eventId(10)}`);
    expect(spoken(second)).toMatch(
      /, notes\.note\.saved to old-crm\.upsert_contact, retrying, attempt 2 of 5$/,
    );
  });

  it("shows only failed and retrying calls under Problems", async () => {
    const hub = feed();
    const user = userEvent.setup();
    await renderDashboard({ ...eight(), tokens: [], api: hub.handle });
    const stream = screen.getByRole("region", { name: "Event stream" });
    await user.click(within(stream).getByRole("button", { name: "Problems" }));
    await waitFor(() => {
      expect(lines(stream)).toHaveLength(2);
    });
    expect(lines(stream)[0]?.getAttribute("href")).toBe(
      `/events?event=${eventId(10)}&status=problems`,
    );
  });

  it("holds new calls while paused", async () => {
    const hub = feed();
    const user = userEvent.setup();
    const { live } = await renderDashboard({
      ...eight(),
      tokens: [],
      api: hub.handle,
    });
    const stream = screen.getByRole("region", { name: "Event stream" });
    await waitFor(() => {
      expect(lines(stream)).toHaveLength(8);
    });
    await user.click(within(stream).getByRole("button", { name: "Pause" }));
    live.sendActivity([event(11, { app: "mailer", event: "mail.sent" })]);
    expect(lines(stream)[0]?.getAttribute("href")).toContain(eventId(10));
    await user.click(within(stream).getByRole("button", { name: "Resume" }));
    expect(lines(stream)[0]?.getAttribute("href")).toContain(eventId(11));
  });

  it("says when there are no events yet", async () => {
    const hub = new FakeEventsApi();
    await renderDashboard({ ...eight(), tokens: [], api: hub.handle });
    expect(
      await screen.findByText(
        "No events yet. They show up here as apps publish them.",
      ),
    ).toBeTruthy();
  });

  it("shows Live events next to Needs attention with 9+ apps", async () => {
    const hub = feed();
    const apps = Array.from({ length: 9 }, (_, i) => anApp(`app-${String(i)}`));
    await renderDashboard({ apps, api: hub.handle });
    const panel = screen.getByRole("region", { name: "Live events" });
    await waitFor(() => {
      expect(lines(panel)).toHaveLength(6);
    });
    expect(
      within(panel)
        .getByRole("link", { name: "All events →" })
        .getAttribute("href"),
    ).toBe("/events");
    expect(screen.queryByRole("region", { name: "Event stream" })).toBeNull();
  });
});
