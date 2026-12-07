// Replay on the Events page, the Overview's Event stream and the Audit page
// (BORG-405 spec §12, BORG-411 spec §3.11), on the whole dashboard with a
// fake hub API. Each Replay's exact request body is checked.
import type { EventSummary } from "@koopla/spec/types";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entry } from "./audit-data.js";
import { anApp, NOW } from "./data.js";
import {
  attempt,
  detailOf,
  event,
  eventId,
  schemaMismatch,
  stats,
} from "./events-data.js";
import { FakeAuditApi, FakeEventsApi, problem } from "./hub-api.js";
import { spoken, withViewport } from "./layout.js";
import { renderDashboard } from "./render.js";
import {
  activeRule,
  deliveryReplay,
  failure,
  REPLAY_ID,
  replay,
  replayedCall,
  ruleSet,
} from "./replay-data.js";

withViewport();

/** A 500 is retried once, a second later. */
const SLOW = { timeout: 3_000 };

let hub: FakeEventsApi;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  hub = new FakeEventsApi();
  hub.stats = stats();
  // invoice-to-budget is the same in the revision the calls ran with (3)
  // and the active one (4), unless a test changes it.
  hub.revisions.set(3, ruleSet(3, [activeRule("invoice-to-budget")]));
  hub.rules = ruleSet(4, [activeRule("invoice-to-budget")]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

/** A paragraph whose whole text, across its bold runs, is text. */
const findLine = (container: HTMLElement, text: string) =>
  within(container).findByText(
    (_, el) => el?.tagName === "P" && el.textContent === text,
  );

/** What the live regions say now. */
const said = () =>
  screen
    .queryAllByRole("status")
    .map((s) => s.textContent)
    .join(" | ");

const mapFailed = schemaMismatch({
  rule: "notes-to-budget",
  call: "call_map",
  reason: "mapping_error",
  last: null,
  attempts: 0,
});

/** A delivered event and a failed one, with their details. */
function board(failed: Partial<EventSummary> = {}) {
  const rows = [
    event(1),
    event(2, {
      app: "invoicer",
      event: "invoice.created",
      status: "failed",
      deliveries: [schemaMismatch({ call: "call_01" })],
      ...failed,
    }),
  ];
  hub.events = rows;
  for (const r of rows) hub.details.set(r.id, detailOf(r));
  return rows;
}

const openEvent = async (id: string) => {
  const view = await renderDashboard({
    path: `/events?event=${id}`,
    api: hub.handle,
  });
  const detail = await screen.findByRole("region", {
    name: "invoicer.invoice.created",
  });
  return { ...view, detail };
};

describe("the detail's Replay (§12.3, §12.4)", () => {
  it("replays the event as it ran, then says it started and moves focus there", async () => {
    board();
    const user = userEvent.setup();
    const { detail } = await openEvent(eventId(2));
    const button = await within(detail).findByRole("button", {
      name: "Replay now",
    });
    expect(within(detail).queryByRole("radiogroup")).toBeNull();
    expect(within(detail).queryByText("Run with")).toBeNull();
    await user.click(button);
    await waitFor(() => {
      expect(hub.starts).toEqual([
        { select: { ids: [eventId(2)] }, against: "original" },
      ]);
    });
    const started = await within(detail).findByText(
      /^Replay started by you at \d\d:\d\d:\d\d · 1 call$/,
    );
    expect(document.activeElement).toBe(started);
    expect(said()).toContain("Replaying budget.add_row");
    expect(await violations()).toEqual([]);
  });

  it("offers Run with when the rule changed, and sends the choice", async () => {
    board();
    hub.rules = ruleSet(9, [activeRule("invoice-to-budget", "new")]);
    hub.revisions.set(8, ruleSet(8, [activeRule("invoice-to-budget")]));
    const row = hub.events[1];
    if (!row) throw new Error("no row");
    hub.details.set(row.id, detailOf(row, { ruleSet: 8 }));
    const user = userEvent.setup();
    const { detail } = await openEvent(eventId(2));
    const group = await within(detail).findByRole("group", {
      name: "Run with",
    });
    expect(
      await findLine(
        detail,
        "invoice-to-budget changed since this event arrived.",
      ),
    ).toBeTruthy();
    const asItRan = within(group).getByRole("radio", { name: "As it ran" });
    expect((asItRan as HTMLInputElement).checked).toBe(true);
    expect(group.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      within(group).getByText("Sends the same input again, with revision 8."),
    ).toBeTruthy();
    await user.click(
      within(group).getByRole("radio", { name: "Current rule" }),
    );
    expect(
      within(group).getByText(
        "Maps the payload again with revision 9. The call keeps its id, so an app that already ran it returns its first result.",
      ),
    ).toBeTruthy();
    expect(await violations()).toEqual([]);
    await user.click(
      within(detail).getByRole("button", { name: "Replay now" }),
    );
    await waitFor(() => {
      expect(hub.starts).toEqual([
        { select: { ids: [eventId(2)] }, against: "current" },
      ]);
    });
  });

  it("explains a failed map whose rule hasn't changed, with no button", async () => {
    board({ deliveries: [mapFailed] });
    hub.revisions.set(3, ruleSet(3, [activeRule("notes-to-budget")]));
    hub.rules = ruleSet(4, [activeRule("notes-to-budget")]);
    const { detail } = await openEvent(eventId(2));
    expect(
      await within(detail).findByText(/hasn't changed since, so a replay/),
    ).toBeTruthy();
    expect(
      within(detail).queryByRole("button", { name: /^Replay/ }),
    ).toBeNull();
  });

  it("replays a failed map with the current rule once it changed", async () => {
    board({ deliveries: [mapFailed] });
    hub.revisions.set(3, ruleSet(3, [activeRule("notes-to-budget")]));
    hub.rules = ruleSet(4, [activeRule("notes-to-budget", "fixed")]);
    const user = userEvent.setup();
    const { detail } = await openEvent(eventId(2));
    await user.click(
      await within(detail).findByRole("button", {
        name: "Replay with the current rule",
      }),
    );
    await waitFor(() => {
      expect(hub.starts).toEqual([
        { select: { ids: [eventId(2)] }, against: "current" },
      ]);
    });
  });

  it("notes a skipped call and replays it alone with its fix", async () => {
    board({ deliveries: [schemaMismatch({ call: "call_01" }), mapFailed] });
    hub.revisions.set(
      3,
      ruleSet(3, [
        activeRule("invoice-to-budget"),
        activeRule("notes-to-budget"),
      ]),
    );
    hub.rules = ruleSet(4, [
      activeRule("invoice-to-budget"),
      activeRule("notes-to-budget"),
    ]);
    const user = userEvent.setup();
    const { detail } = await openEvent(eventId(2));
    await user.click(
      await within(detail).findByRole("button", {
        name: "Replay 2 failed calls",
      }),
    );
    expect(
      await findLine(
        detail,
        "budget.add_row wasn't replayed: its map failed when it ran, so there's no input to send.",
      ),
    ).toBeTruthy();
    await user.click(
      within(detail).getByRole("button", {
        name: "Replay with the current rule",
      }),
    );
    await waitFor(() => {
      expect(hub.starts).toEqual([
        { select: { ids: [eventId(2)] }, against: "original" },
        { select: { ids: ["call_map"] }, against: "current" },
      ]);
    });
  });

  it("says when there was nothing to replay", async () => {
    board();
    hub.startAnswer = problem(409, "nothing_to_replay", "Nothing to replay.");
    hub.planAnswer = Response.json({
      at: new Date(NOW).toISOString(),
      against: "original",
      calls: [],
      missing: [eventId(2)],
    });
    const user = userEvent.setup();
    const { detail } = await openEvent(eventId(2));
    await user.click(
      await within(detail).findByRole("button", { name: "Replay now" }),
    );
    expect(
      await within(detail).findByText(
        "Nothing to replay: its calls were replayed from somewhere else.",
      ),
    ).toBeTruthy();
    expect(hub.plans).toEqual([
      { select: { ids: [eventId(2)] }, against: "original" },
    ]);
  });

  it("says when the rules changed while it started", async () => {
    board();
    hub.startAnswer = problem(409, "rules_changed", "The rules changed.");
    const user = userEvent.setup();
    const { detail } = await openEvent(eventId(2));
    await user.click(
      await within(detail).findByRole("button", { name: "Replay now" }),
    );
    expect(
      await within(detail).findByText(/^The rules changed while this started/),
    ).toBeTruthy();
  });

  it("says when it couldn't start, with the problem's title", async () => {
    board();
    hub.startAnswer = problem(500, "internal", "Hub error.");
    const user = userEvent.setup();
    const { detail } = await openEvent(eventId(2));
    await user.click(
      await within(detail).findByRole("button", { name: "Replay now" }),
    );
    expect(
      await within(detail).findByText("Couldn't start the replay."),
    ).toBeTruthy();
    expect(within(detail).getByText("internal")).toBeTruthy();
    expect(await violations()).toEqual([]);
  });
});

describe("the timeline after a replay (§12.4)", () => {
  it("says who replayed, counts the run and divides the attempts", async () => {
    const replayed = replayedCall({
      call: "call_01",
      state: "delivered",
      attempts: 2,
      replay: deliveryReplay({ base: 1 }),
      last: {
        attempt: 2,
        outcome: "ok",
        startedAt: new Date(NOW - 30_000).toISOString(),
        durationMs: 61,
      },
    });
    const row = event(2, {
      app: "invoicer",
      event: "invoice.created",
      status: "delivered",
      deliveries: [replayed],
    });
    hub.events = [row];
    hub.details.set(
      row.id,
      detailOf(row, {}, () => [
        attempt({ attempt: 1, outcome: "output_invalid" }),
        attempt({ attempt: 2, outcome: "ok" }),
      ]),
    );
    const { detail } = await openEvent(row.id);
    // The step, its run's words, and the divider between the attempts.
    expect(await within(detail).findByText("Replayed by you")).toBeTruthy();
    expect(
      within(detail).getByText(
        /^Replayed by you at \d\d:\d\d:\d\d · as it ran$/,
      ).tagName,
    ).toBe("LI");
    expect(
      within(detail).queryByRole("button", { name: /^Replay/ }),
    ).toBeNull();
  });
});

describe("the batch bar (§12.6)", () => {
  const openFailed = async () => {
    const view = await renderDashboard({
      path: "/events?status=failed",
      api: hub.handle,
    });
    await screen.findByText(
      "Fixed the cause? Replay the failed calls in this list.",
    );
    return view;
  };

  it("plans the list's filter, confirms in a dialog, and follows the progress", async () => {
    board();
    const user = userEvent.setup();
    await openFailed();
    const bar = screen.getByRole("button", { name: "Replay failed calls…" });
    await user.click(bar);
    const dialog = await screen.findByRole("dialog", {
      name: "Replay 1 failed call?",
    });
    expect(hub.plans).toEqual([{ select: {}, against: "original" }]);
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(await violations()).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: "Replay 1 call" }),
    );
    await waitFor(() => {
      expect(hub.starts).toEqual([{ select: {}, against: "original" }]);
    });
    const line = await screen.findByText(/^Replaying 1 call/);
    expect(document.activeElement).toBe(line.closest("p"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("traps Tab in the dialog, and Escape gives focus back to the bar", async () => {
    board();
    const user = userEvent.setup();
    await openFailed();
    const bar = screen.getByRole("button", { name: "Replay failed calls…" });
    await user.click(bar);
    const dialog = await screen.findByRole("dialog");
    await user.tab();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Replay 1 call" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(bar);
  });

  it("names the filter in the plan's body", async () => {
    board();
    const user = userEvent.setup();
    await renderDashboard({
      path: "/events?status=failed&app=budget&q=inv",
      api: hub.handle,
    });
    await user.click(
      await screen.findByRole("button", { name: "Replay failed calls…" }),
    );
    await waitFor(() => {
      expect(hub.plans).toEqual([
        { select: { app: "budget", q: "inv" }, against: "original" },
      ]);
    });
  });

  it("says when more than 1,000 calls match", async () => {
    board();
    hub.planAnswer = problem(422, "replay_too_large", "Too many.");
    const user = userEvent.setup();
    await openFailed();
    await user.click(
      screen.getByRole("button", { name: "Replay failed calls…" }),
    );
    expect(
      await screen.findByText(/^More than 1,000 failed calls match\./),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("isn't there without the Failed chip", async () => {
    board();
    await renderDashboard({ path: "/events", api: hub.handle });
    await screen.findByRole("listbox", { name: "Events" });
    expect(
      screen.queryByRole("button", { name: "Replay failed calls…" }),
    ).toBeNull();
  });
});

describe("the Overview's Event stream (§12.7)", () => {
  const apps = () =>
    [
      "shop",
      "invoicer",
      "notes",
      "crm",
      "mailer",
      "budget",
      "stock",
      "cal",
    ].map((id) => anApp(id));
  const stream = () => screen.getByRole("region", { name: "Event stream" });
  const NAME = "Replay invoicer.invoice.created to budget.add_row";

  it("replays the line's call as it ran, then focuses the line's link", async () => {
    board();
    const user = userEvent.setup();
    await renderDashboard({ apps: apps(), tokens: [], api: hub.handle });
    const button = await within(stream()).findByRole("button", { name: NAME });
    expect(button.closest("a")).toBeNull();
    expect(await violations()).toEqual([]);
    await user.click(button);
    await waitFor(() => {
      expect(hub.starts).toEqual([
        { select: { ids: ["call_01"] }, against: "original" },
      ]);
    });
    await waitFor(() => {
      expect(within(stream()).queryByRole("button", { name: NAME })).toBeNull();
    });
    expect(document.activeElement?.getAttribute("href")).toBe(
      `/events?event=${eventId(2)}`,
    );
    expect(said()).toContain("Replaying budget.add_row");
  });

  it("has no Replay on a failed map", async () => {
    board({ deliveries: [mapFailed] });
    await renderDashboard({ apps: apps(), tokens: [], api: hub.handle });
    await within(stream()).findByText(/invoicer\.invoice\.created/);
    expect(
      within(stream()).queryByRole("button", { name: /^Replay/ }),
    ).toBeNull();
  });

  it("says when it was replayed from somewhere else", async () => {
    board();
    hub.startAnswer = problem(409, "nothing_to_replay", "Nothing to replay.");
    const user = userEvent.setup();
    await renderDashboard({ apps: apps(), tokens: [], api: hub.handle });
    await user.click(
      await within(stream()).findByRole("button", { name: NAME }),
    );
    await waitFor(() => {
      expect(said()).toContain(
        "Nothing to replay: it was replayed from somewhere else",
      );
    });
  });

  it("offers Retry, described by the problem, when it fails", async () => {
    board();
    hub.startAnswer = problem(500, "internal", "Hub error.");
    const user = userEvent.setup();
    await renderDashboard({ apps: apps(), tokens: [], api: hub.handle });
    await user.click(
      await within(stream()).findByRole("button", { name: NAME }),
    );
    const retry = await within(stream()).findByRole("button", {
      name: `Retry: ${NAME}`,
    });
    expect(
      document.getElementById(retry.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("internal");
    expect(said()).toContain("Couldn't replay budget.add_row");
    expect(await violations()).toEqual([]);
  });

  it("keeps a replayed line under Problems as it moves on", async () => {
    const rows = board();
    const user = userEvent.setup();
    const { live } = await renderDashboard({
      apps: apps(),
      tokens: [],
      api: hub.handle,
    });
    await user.click(
      within(stream()).getByRole("button", { name: "Problems" }),
    );
    await user.click(
      await within(stream()).findByRole("button", { name: NAME }),
    );
    await waitFor(() => {
      expect(hub.starts).toHaveLength(1);
    });
    const failed = rows[1];
    if (!failed) throw new Error("no row");
    live.sendActivity([
      {
        ...failed,
        status: "delivered",
        changes: 3,
        deliveries: [
          replayedCall({
            call: "call_01",
            state: "delivered",
            attempts: 2,
            replay: deliveryReplay({ base: 1 }),
          }),
        ],
      },
    ]);
    await waitFor(() => {
      expect(spoken(within(stream()).getAllByRole("link")[0])).toMatch(
        /delivered on replay$/,
      );
    });
  });

  it("keeps the line and its button when the stream moves the call before the answer", async () => {
    const rows = board();
    hub.startAnswer = "never";
    const user = userEvent.setup();
    const { live } = await renderDashboard({
      apps: apps(),
      tokens: [],
      api: hub.handle,
    });
    await user.click(
      within(stream()).getByRole("button", { name: "Problems" }),
    );
    await user.click(
      await within(stream()).findByRole("button", { name: NAME }),
    );
    const failed = rows[1];
    if (!failed) throw new Error("no row");
    live.sendActivity([
      {
        ...failed,
        status: "pending",
        changes: 2,
        deliveries: [replayedCall({ call: "call_01", attempts: 1 })],
      },
    ]);
    const button = within(stream()).getByRole("button", {
      name: "Replaying…",
    });
    expect(document.activeElement).toBe(button);
    expect(spoken(within(stream()).getAllByRole("link")[0])).toMatch(
      /invoicer\.invoice\.created to budget\.add_row, sending$/,
    );
  });
});

describe("replay.started on the Audit page (BORG-411 spec §3.11)", () => {
  let audit: FakeAuditApi;
  beforeEach(() => {
    audit = new FakeAuditApi();
  });

  const started = (detail: Record<string, unknown> = {}) =>
    entry(
      7,
      "replay.started",
      {
        replay: REPLAY_ID,
        against: "original",
        select: { app: "budget" },
        count: 3,
        skipped: 0,
        actions: { "budget.add_row": 3 },
        ...detail,
      },
      { apps: ["budget"] },
    );

  const openDetails = async () => {
    await renderDashboard({ path: "/audit", api: audit.handle });
    const item = (await screen.findByText(/replayed/)).closest("li");
    if (!item) throw new Error("no entry");
    await userEvent.click(
      within(item).getByRole("button", { name: "Details" }),
    );
    return item;
  };

  it("reads the result when Details opens: delivered and failed again", async () => {
    audit.entries = [started()];
    audit.replays.set(
      REPLAY_ID,
      replay({
        progress: {
          pending: 0,
          sending: 0,
          delivered: 1,
          failed: 2,
          untracked: 0,
        },
        failures: [
          failure(),
          failure({
            call: "call_02",
            last: {
              attempt: 2,
              startedAt: new Date(NOW).toISOString(),
              durationMs: 10_000,
              outcome: "timeout",
            },
          }),
        ],
      }),
    );
    const item = await openDetails();
    expect(item.textContent).toContain(
      "Operator replayed 3 failed calls to budget.add_row",
    );
    expect(
      await within(item).findByText(
        "1 delivered · 2 failed again: schema mismatch, timeout",
      ),
    ).toBeTruthy();
    const link = within(item).getAllByRole("link", { name: eventId(2) })[0];
    expect(link?.getAttribute("href")).toBe(`/events?event=${eventId(2)}`);
    expect(audit.requests).toContain(`GET /api/v1/replays/${REPLAY_ID}`);
    expect(await violations()).toEqual([]);
  });

  it("says checking… while it reads", async () => {
    audit.entries = [started()];
    audit.replayAnswer = "never";
    const item = await openDetails();
    expect(within(item).getByText("checking…")).toBeTruthy();
  });

  it("says not on this hub for a replay it doesn't know", async () => {
    audit.entries = [started()];
    const item = await openDetails();
    expect(await within(item).findByText("not on this hub")).toBeTruthy();
  });

  it("says couldn't load, with Retry", async () => {
    audit.entries = [started()];
    audit.replayAnswer = problem(500, "internal", "Hub error.");
    const item = await openDetails();
    expect(
      await within(item).findByText("couldn't load", {}, SLOW),
    ).toBeTruthy();
    audit.replayAnswer = undefined;
    audit.replays.set(REPLAY_ID, replay());
    await userEvent.click(within(item).getByRole("button", { name: "Retry" }));
    expect(await within(item).findByText("3 running")).toBeTruthy();
  });
});
