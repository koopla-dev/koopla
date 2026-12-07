// The Events page (BORG-405 spec §2–§7), on the whole dashboard with a fake
// hub API.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW } from "./data.js";
import {
  attempt,
  delivery,
  detailOf,
  event,
  eventId,
  pausedDelivery,
  retryingDelivery,
  schemaMismatch,
  stats,
} from "./events-data.js";
import { FakeEventsApi, problem } from "./hub-api.js";
import { spoken, withViewport } from "./layout.js";
import { renderDashboard } from "./render.js";

withViewport();

/** A 500 is retried once, a second later. */
const SLOW = { timeout: 3_000 };

let hub: FakeEventsApi;

beforeEach(() => {
  // The clock runs from NOW: the feed tells refetches apart by their time.
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  hub = new FakeEventsApi();
  hub.stats = stats();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (path = "/events") => renderDashboard({ path, api: hub.handle });

const list = () => screen.getByRole("listbox", { name: "Events" });
const options = () => within(list()).getAllByRole("option");
const option = (i: number) => {
  const o = options()[i];
  if (o === undefined) throw new Error(`no option ${String(i)}`);
  return o;
};
const names = () => options().map(spoken);
const eventsRequests = () =>
  hub.requests.filter((r) => /^GET \/api\/v1\/events(\?|$)/.test(r));

/** Three events: delivered, failed on a schema mismatch, and retrying. */
function three() {
  const rows = [
    event(1),
    event(2, {
      app: "invoicer",
      event: "invoice.created",
      status: "failed",
      deliveries: [schemaMismatch()],
    }),
    event(3, {
      app: "notes",
      event: "note.saved",
      status: "retrying",
      deliveries: [retryingDelivery()],
    }),
  ];
  hub.events = rows;
  for (const r of rows) hub.details.set(r.id, detailOf(r));
  return rows;
}

describe("the header (spec §2)", () => {
  it("says the range's events, first-try share and failures", async () => {
    three();
    await open();
    expect(await screen.findByText("512")).toBeTruthy();
    expect(screen.getByText("98.9%")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "Events per minute over the last hour: 512 events, 4 failed",
      }),
    ).toBeTruthy();
  });

  it("asks for the range's stats and keeps it in the URL", async () => {
    three();
    const user = userEvent.setup();
    const { router } = await open();
    await user.click(screen.getByRole("button", { name: "24h" }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ range: "24h" });
    });
    expect(hub.requests).toContain("GET /api/v1/event-stats?range=24h");
    expect(
      screen.getByRole("button", { name: "24h" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("names the Live toggle by its state and its action", async () => {
    three();
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "Live, pause" }));
    expect(screen.getByRole("button", { name: "Paused, resume" })).toBeTruthy();
  });
});

describe("the list (spec §3)", () => {
  it("lists the newest events first, each named in full", async () => {
    three();
    await open();
    await screen.findByRole("listbox", { name: "Events" });
    expect(names()).toEqual([
      expect.stringMatching(
        /notes\.note\.saved, from notes, 1 rule, retrying, attempt 2 of 5$/,
      ),
      expect.stringMatching(
        /invoicer\.invoice\.created, from invoicer, 1 rule, failed$/,
      ),
      expect.stringMatching(
        /shop\.order\.paid, from shop, 1 rule, delivered in 38 ms$/,
      ),
    ]);
    expect(options()[0]?.getAttribute("aria-setsize")).toBe("3");
  });

  it("adds streamed events at the top and updates them in place", async () => {
    const rows = three();
    const { live } = await open();
    await screen.findByRole("listbox", { name: "Events" });
    live.sendActivity([event(4, { app: "mailer", event: "mail.sent" })]);
    expect(names()[0]).toMatch(/mailer\.mail\.sent/);
    const retried = rows[2];
    if (!retried) throw new Error("no row");
    live.sendActivity([
      {
        ...retried,
        status: "delivered",
        changes: 2,
        deliveries: [delivery("notes-to-crm", "old-crm.upsert_contact")],
      },
    ]);
    expect(options()).toHaveLength(4);
    expect(names()[1]).toMatch(
      /note\.saved, from notes, 1 rule, delivered in 38 ms$/,
    );
  });

  it("holds streamed events while paused, behind a button that resumes", async () => {
    three();
    const user = userEvent.setup();
    const { live } = await open();
    await screen.findByRole("listbox", { name: "Events" });
    await user.click(screen.getByRole("button", { name: "Live, pause" }));
    live.sendActivity([event(4), event(5)]);
    expect(options()).toHaveLength(3);
    await user.click(
      screen.getByRole("button", { name: "2 new events · Resume" }),
    );
    expect(options()).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Live, pause" })).toBeTruthy();
  });

  it("refetches the page after a gap in the stream", async () => {
    three();
    const { live } = await open();
    await screen.findByRole("listbox", { name: "Events" });
    const before = eventsRequests().length;
    hub.events.push(event(9));
    live.sendActivity([], true);
    await waitFor(() => {
      expect(options()).toHaveLength(4);
    });
    expect(eventsRequests().length).toBeGreaterThan(before);
  });
});

describe("filters (spec §4)", () => {
  it("presses Retrying and Failed for status=problems and asks for both", async () => {
    three();
    await open("/events?status=problems");
    const chips = within(screen.getByRole("group", { name: "Status" }));
    const pressed = (name: string) =>
      chips.getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("All")).toBe("false");
    expect(pressed("Retrying")).toBe("true");
    expect(pressed("Failed")).toBe("true");
    expect(eventsRequests().at(-1)).toContain("status=retrying%2Cfailed");
    await waitFor(() => {
      expect(options()).toHaveLength(2);
    });
  });

  it("writes problems to the URL when both problem chips are pressed", async () => {
    three();
    const user = userEvent.setup();
    const { router } = await open();
    const chips = within(screen.getByRole("group", { name: "Status" }));
    await user.click(chips.getByRole("button", { name: "Failed" }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ status: "failed" });
    });
    await user.click(chips.getByRole("button", { name: "Retrying" }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ status: "problems" });
    });
    await user.click(chips.getByRole("button", { name: "All" }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
  });

  it("filters paused events with the Paused chip (ADR-0022 §6)", async () => {
    const rows = three();
    const paused = event(4, {
      app: "invoicer",
      event: "invoice.created",
      status: "paused",
      deliveries: [pausedDelivery()],
    });
    hub.events = [...rows, paused];
    const user = userEvent.setup();
    const { router } = await open();
    await screen.findByRole("listbox", { name: "Events" });
    const chips = within(screen.getByRole("group", { name: "Status" }));
    expect(chips.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "All",
      "Delivered",
      "Retrying",
      "Paused",
      "Failed",
    ]);
    await user.click(chips.getByRole("button", { name: "Paused" }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ status: "paused" });
    });
    expect(eventsRequests().at(-1)).toContain("status=paused");
    await waitFor(() => {
      expect(names()).toEqual([
        expect.stringMatching(
          /, invoicer\.invoice\.created, from invoicer, 1 rule, paused, held until the rule resumes$/,
        ),
      ]);
    });
    await user.click(chips.getByRole("button", { name: "Failed" }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        status: "paused,failed",
      });
    });
  });

  it("searches 250 ms after the last key and says how many events show", async () => {
    three();
    const user = userEvent.setup();
    const { router } = await open();
    await screen.findByRole("listbox", { name: "Events" });
    await user.type(
      screen.getByRole("searchbox", { name: "Filter events" }),
      "invoice",
    );
    expect(router.state.location.search).toEqual({});
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ q: "invoice" });
    });
    await waitFor(() => {
      expect(options()).toHaveLength(1);
    });
    expect(screen.getByText("1 event")).toBeTruthy();
  });

  it("shows the app and rule filters, and moves focus when one is removed", async () => {
    three();
    const user = userEvent.setup();
    const { router } = await open("/events?app=budget&rule=invoice-to-budget");
    expect(screen.getByText("Only events that involve")).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Remove filter: app budget" }),
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        rule: "invoice-to-budget",
      });
    });
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Remove filter: rule invoice-to-budget",
    );
  });
});

describe("selection and the detail (spec §5, §7)", () => {
  it("opens a clicked event at once and keeps it in the URL", async () => {
    const rows = three();
    const user = userEvent.setup();
    const { router } = await open();
    await screen.findByRole("listbox", { name: "Events" });
    const failed = rows[1];
    if (!failed) throw new Error("no row");
    await user.click(option(1));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ event: failed.id });
    });
    const detail = await screen.findByRole("region", {
      name: "invoicer.invoice.created",
    });
    expect(
      within(detail).getByRole("region", { name: "Payload, JSON" }),
    ).toBeTruthy();
    expect(
      within(detail).getByRole("heading", { name: /budget\.add_row/ }),
    ).toBeTruthy();
    expect(
      within(detail).getByRole("region", {
        name: "Input sent, rule invoice-to-budget, JSON",
      }),
    ).toBeTruthy();
    expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
  });

  it("moves the selection with the arrow keys and follows it with the detail", async () => {
    three();
    const user = userEvent.setup();
    const { router } = await open();
    await screen.findByRole("listbox", { name: "Events" });
    await user.click(option(0));
    await screen.findByRole("region", { name: "notes.note.saved" });
    await user.keyboard("{ArrowDown}");
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ event: eventId(2) });
    });
    expect(document.activeElement).toBe(options()[1]);
    expect(
      await screen.findByRole("region", { name: "invoicer.invoice.created" }),
    ).toBeTruthy();
    await user.keyboard("{End}");
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ event: eventId(1) });
    });
  });

  it("says when the event in the URL is gone, and shows the newest instead", async () => {
    three();
    const user = userEvent.setup();
    const { router } = await open(`/events?event=${eventId(77)}`);
    expect(
      await screen.findByRole("heading", { name: "This event is gone" }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Show the newest events" }),
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
  });

  it("shows a paused call as queued, waiting to be mapped (ADR-0022 §6, §10)", async () => {
    const row = event(5, {
      app: "invoicer",
      event: "invoice.created",
      status: "paused",
      deliveries: [pausedDelivery()],
    });
    hub.events = [row];
    hub.details.set(row.id, detailOf(row));
    await open(`/events?event=${row.id}`);
    const detail = await screen.findByRole("region", {
      name: "invoicer.invoice.created",
    });
    expect(within(detail).getByText("rule paused · held")).toBeTruthy();
    expect(within(detail).queryByText(/skipped/)).toBeNull();
    expect(
      within(detail).getByText(
        "Not mapped yet. The rule's map runs when the rule resumes.",
      ),
    ).toBeTruthy();
    expect(
      within(detail).queryByRole("region", { name: /^Input sent/ }),
    ).toBeNull();
    expect(within(detail).getByText("No attempt yet.")).toBeTruthy();
  });

  it("names the pinned version an attempt's input was checked against (ADR-0022 §5)", async () => {
    const row = event(6, {
      app: "invoicer",
      event: "invoice.created",
      deliveries: [delivery("invoice-to-budget", "budget.add_row")],
    });
    hub.events = [row];
    hub.details.set(
      row.id,
      detailOf(row, {}, () => [attempt({ pinned: "3.0.2" })]),
    );
    await open(`/events?event=${row.id}`);
    const detail = await screen.findByRole("region", {
      name: "invoicer.invoice.created",
    });
    expect(
      within(detail).getByRole("button", {
        name: /✓ 200 OK in 38 ms · pinned to v3\.0\.2$/,
      }),
    ).toBeTruthy();
  });

  it("lists why an invalid event wasn't routed", async () => {
    const row = event(4, {
      valid: false,
      status: "failed",
      deliveries: [],
    });
    hub.events = [row];
    hub.details.set(row.id, detailOf(row));
    await open(`/events?event=${row.id}`);
    const detail = await screen.findByRole("region", {
      name: "shop.order.paid",
    });
    expect(within(detail).getByText("Not routed")).toBeTruthy();
    expect(
      within(detail).getByText("The payload breaks shop's contract v1.2.0"),
    ).toBeTruthy();
    expect(
      within(detail).getByText("/payload/id: id is required"),
    ).toBeTruthy();
  });

  it("says when the detail fails, with a Retry", async () => {
    const rows = three();
    hub.detailAnswer = problem(500, "internal", "Store down.");
    await open(`/events?event=${rows[0]?.id ?? ""}`);
    expect(
      await screen.findByText("Couldn't load this event.", {}, SLOW),
    ).toBeTruthy();
  });
});

describe("states (spec §6)", () => {
  it("says a hub with no events has none yet, and turns the chips off", async () => {
    await open();
    expect(
      await screen.findByRole("heading", { name: "No events yet" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "How events work" })).toBeTruthy();
    const chips = within(screen.getByRole("group", { name: "Status" }));
    for (const chip of chips.getAllByRole("button"))
      expect((chip as HTMLButtonElement).disabled).toBe(true);
  });

  it("says no event involves an app", async () => {
    three();
    await open("/events?app=budget");
    await waitFor(() => {
      // The failed event calls budget, so it matches.
      expect(options()).toHaveLength(1);
    });
    cleanup();
    await open("/events?app=stock");
    expect(
      await screen.findByText('No events involve "stock" in the last 7 days.'),
    ).toBeTruthy();
  });

  it("says no event matches other filters, with Clear filters", async () => {
    three();
    const user = userEvent.setup();
    const { router } = await open("/events?q=zzz&app=shop");
    expect(
      await screen.findByText("No events match these filters."),
    ).toBeTruthy();
    const clears = screen.getAllByRole("button", { name: "Clear filters" });
    const last = clears.at(-1);
    if (last === undefined) throw new Error("no Clear filters");
    await user.click(last);
    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
  });

  it("says when the list fails, and retries", async () => {
    three();
    hub.listAnswer = problem(500, "internal", "Store down.");
    const user = userEvent.setup();
    await open();
    expect(
      await screen.findByText("Couldn't load events.", {}, SLOW),
    ).toBeTruthy();
    hub.listAnswer = undefined;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(options()).toHaveLength(3);
    });
  });

  it("stops a long fruitless search and offers to search further", async () => {
    // 20 events that don't match, read 1 at a time.
    hub.events = Array.from({ length: 20 }, (_, i) => event(i + 1));
    hub.scan = 1;
    const user = userEvent.setup();
    await open("/events?status=failed");
    expect(
      await screen.findByText("No match in the newest 50,000 events."),
    ).toBeTruthy();
    const asked = eventsRequests().length;
    await user.click(screen.getByRole("button", { name: "Search further" }));
    await waitFor(() => {
      expect(eventsRequests().length).toBeGreaterThan(asked);
    });
  });

  it("says when the chart fails, with a Retry", async () => {
    three();
    hub.statsAnswer = problem(500, "internal", "Store down.");
    await open();
    expect(
      await screen.findByText("Couldn't load the chart.", {}, SLOW),
    ).toBeTruthy();
  });
});
