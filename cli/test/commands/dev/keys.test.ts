// Focus and keys (spec cli-dev §4), the filter (§6.5), pause (§6.4),
// holding (§6.3), toasts (§9), and what r, o, t and e ask for (§7.2, §8).
import { describe, expect, it } from "vitest";
import { plainText } from "../../../src/kit/index.js";
import {
  appDetails,
  eventsMode,
  liveRows,
  rightView,
  selectedRow,
  type State,
} from "../../../src/commands/dev/model/index.js";
import { HUB, T0, event, evt, moved } from "./fixtures.js";
import { FILE, failed, world } from "./world.js";

const ids = (state: State) => liveRows(state).rows.map((r) => r.event.id);
const toastText = (state: State) =>
  state.toast === null
    ? null
    : [
        plainText(state.toast.said.subject),
        ...state.toast.said.detail.map(plainText),
      ].join(" · ");

describe("focus (spec §4)", () => {
  it("starts in Apps with the paired app selected, its details on the right", () => {
    const run = world();
    expect(run.state.ui.focus).toBe("apps");
    expect(appDetails(run.state)?.app.app).toBe("shop");
    expect(rightView(run.state)).toEqual({ kind: "app" });
  });

  it("goes Apps → Live events → the right pane → Apps with Tab, back with Shift-Tab", () => {
    const run = world();
    const seen = [run.state.ui.focus];
    for (let i = 0; i < 3; i++) seen.push(run.keys("tab").state.ui.focus);
    for (let i = 0; i < 3; i++) seen.push(run.keys("backTab").state.ui.focus);
    expect(seen).toEqual([
      "apps",
      "events",
      "right",
      "apps",
      "right",
      "events",
      "apps",
    ]);
  });

  it("jumps with 1, 2 and 3; 3 shows the rules list", () => {
    const run = world();
    expect(run.keys("2").state.ui.focus).toBe("events");
    run.keys("3");
    expect(run.state.ui.focus).toBe("right");
    expect(rightView(run.state)).toEqual({ kind: "rules" });
    expect(run.keys("1").state.ui.focus).toBe("apps");
    expect(rightView(run.state)).toEqual({ kind: "rules" });
  });

  it("moving in Apps shows the selected app's details and reads them", () => {
    const run = world().keys("3", "1");
    run.keys("down");
    expect(appDetails(run.state)?.app.app).toBe("budget");
    expect(rightView(run.state)).toEqual({ kind: "app" });
    expect(run.take().effects).toEqual([
      { type: "read-app", app: "budget", version: "1.0.0" },
    ]);
    expect(run.keys("G").state.ui.app).toBe("invoicer");
    expect(run.keys("k", "k", "k").state.ui.app).toBe("shop");
  });

  it("Esc goes back one step: a rule to the list, the list and an event to where they were opened from", () => {
    const run = world().keys("2", "enter");
    expect(rightView(run.state)).toEqual({ kind: "event", id: evt(3) });
    expect(run.state.ui.focus).toBe("right");
    expect(run.take().effects).toEqual([{ type: "read-event", id: evt(3) }]);
    run.keys("escape");
    expect([
      run.state.ui.focus,
      rightView(run.state).kind,
      run.state.event,
    ]).toEqual(["events", "app", null]);
    run.keys("3", "enter");
    expect(rightView(run.state)).toEqual({
      kind: "rule",
      rule: "invoice-on-order",
    });
    run.keys("escape");
    expect([run.state.ui.focus, rightView(run.state).kind]).toEqual([
      "right",
      "rules",
    ]);
    run.keys("escape");
    expect([run.state.ui.focus, rightView(run.state).kind]).toEqual([
      "events",
      "app",
    ]);
  });

  it("Enter on an app moves into its details; Esc goes back to Apps", () => {
    const run = world().keys("enter");
    expect([run.state.ui.focus, rightView(run.state).kind]).toEqual([
      "right",
      "app",
    ]);
    expect(run.keys("escape").state.ui.focus).toBe("apps");
  });

  it("in compact layout the right pane takes Live events' place until Esc or 2", () => {
    const run = world().keys("2", "enter");
    expect(run.state.ui.rightOpen).toBe(true);
    expect(run.keys("2").state.ui.rightOpen).toBe(false);
    run.keys("3");
    expect(run.state.ui.rightOpen).toBe(true);
    expect(run.keys("escape").state.ui.rightOpen).toBe(false);
  });

  it("scrolls a detail by a line, a page, top and bottom, within what was drawn", () => {
    const run = world().keys("enter");
    expect(run.keys("j", "j").state.ui.scroll).toBe(2);
    expect(run.keys("pageDown").state.ui.scroll).toBe(7);
    expect(run.keys("G").state.ui.scroll).toBe(20);
    expect(run.keys("down").state.ui.scroll).toBe(20);
    expect(run.keys("g").state.ui.scroll).toBe(0);
  });

  it("keeps focus, selection, filter and pause whatever the screen does: the model has no size", () => {
    const run = world().keys("2", "down", "p", "/", "s", "h", "enter");
    expect(Object.keys(run.state)).not.toContain("size");
    expect(run.state.ui).toMatchObject({
      focus: "events",
      holding: true,
      paused: true,
      filter: { text: "sh", editing: false },
    });
  });
});

describe("the help overlay (spec §4.1)", () => {
  it("only Esc, ?, q and Ctrl-C act while it's open", () => {
    const run = world().keys("?");
    expect(run.state.ui.help).toBe(true);
    run.keys("2", "j", "p", "tab");
    expect(run.state.ui).toMatchObject({
      focus: "apps",
      paused: false,
      help: true,
    });
    expect(run.keys("?").state.ui.help).toBe(false);
    run.keys("?", "escape");
    expect(run.state.ui.help).toBe(false);
    run.keys("?", "q");
    expect(toastText(run.state)).toBe(
      "Press q again to quit · ctrl+c also works",
    );
    run.take();
    run.keys("ctrlC");
    expect(run.take().effects).toEqual([{ type: "quit", code: 130 }]);
  });
});

describe("quitting (spec §4)", () => {
  it("quits on a second q within 2 s, and asks again after", () => {
    const run = world().keys("q");
    expect(run.take().effects).toEqual([{ type: "wake", at: T0 + 7000 }]);
    run.later(2001).keys("q");
    expect(run.take().effects).not.toContainEqual({ type: "quit", code: 0 });
    run.later(1999).keys("q");
    expect(run.take().effects).toContainEqual({ type: "quit", code: 0 });
  });
});

describe("toasts (spec §9)", () => {
  it("goes after 4 s, unless it is ✕ or !, which stay until the next key", () => {
    const run = world();
    run.send({
      type: "applied",
      outcome: {
        kind: "applied",
        files: [FILE],
        saved: ["rules/invoices.yaml"],
        changed: ["invoice-on-order"],
        added: [],
        removed: [],
      },
    });
    expect(toastText(run.state)).toBe(
      "Applied rules/invoices.yaml · 1 rule changed",
    );
    expect(run.take().effects).toContainEqual({ type: "wake", at: T0 + 9000 });
    run.later(3999).send({ type: "wake" });
    expect(run.state.toast).not.toBeNull();
    run.later(1).send({ type: "wake" });
    expect(run.state.toast).toBeNull();

    run.send({
      type: "applied",
      outcome: {
        kind: "refused",
        byHub: false,
        files: [
          {
            ...FILE,
            problems: [
              {
                line: 12,
                column: 3,
                code: "mapping_error",
                at: "/map/amount",
                message: "$.total isn't in shop.order.paid",
              },
            ],
          },
        ],
      },
    });
    expect(toastText(run.state)).toBe(
      "rules/invoices.yaml:12 didn't load · $.total isn't in shop.order.paid",
    );
    run.later(60_000).send({ type: "tick" });
    expect(run.state.toast).not.toBeNull();
    run.keys("j");
    expect(run.state.toast).toBeNull();
  });

  it("shows one at a time: a newer one replaces it", () => {
    const run = world().keys("q", "o");
    expect(toastText(run.state)).toBe(`Opened ${HUB}/apps/shop`);
  });
});

describe("Live events: filter, pause and holding (spec §6.3–§6.5)", () => {
  it("filters on any part of the event, the action, the id or the status words", () => {
    const run = world().keys("/");
    expect(run.state.ui.focus).toBe("events");
    run.keys("B", "U", "D");
    expect(ids(run.state)).toEqual([evt(2)]);
    run.keys("backspace", "backspace", "backspace", "f", "a", "i", "l");
    expect(ids(run.state)).toEqual([evt(2)]);
    run.keys(
      "backspace",
      "backspace",
      "backspace",
      "backspace",
      "n",
      "o",
      " ",
      "r",
      "u",
      "l",
      "e",
    );
    expect(ids(run.state)).toEqual([evt(3)]);
    // Typing goes to the filter: p, q and 1 are text while the input is open.
    run.keys("enter");
    expect(run.state.ui.filter).toEqual({ text: "no rule", editing: false });
    // It applies to new rows as they arrive.
    run.activity(event({ id: evt(9), event: "stock.out" }));
    expect(ids(run.state)).toEqual([evt(9), evt(3)]);
    run.keys("escape");
    expect(run.state.ui.filter).toBeNull();
    expect(ids(run.state)).toHaveLength(4);
  });

  it("Esc while typing clears it; Enter on nothing closes it", () => {
    const run = world().keys("/", "x", "escape");
    expect(run.state.ui.filter).toBeNull();
    expect(run.keys("/", "enter").state.ui.filter).toBeNull();
  });

  it("p freezes the pane at once and counts what's new; p again is live with them", () => {
    const run = world().keys("p");
    expect(eventsMode(run.state)).toBe("paused");
    run.activity(event({ id: evt(7) }), event({ id: evt(8) }));
    expect(ids(run.state)).toEqual([evt(3), evt(2), evt(1)]);
    expect(liveRows(run.state).fresh).toBe(2);
    // Rows already shown keep updating.
    run.activity({
      ...failed,
      changes: 6,
      status: "delivered",
      deliveries: failed.deliveries.map((d) => moved(d, "delivered")),
    });
    expect(liveRows(run.state).rows[1]?.status.kind).toBe("delivered");
    run.keys("p");
    expect(eventsMode(run.state)).toBe("live");
    expect(ids(run.state)).toEqual([evt(8), evt(7), evt(3), evt(2), evt(1)]);
  });

  it("moving down holds the pane; ↑ from the top row, g and Home go back to live", () => {
    const run = world().keys("2");
    expect(selectedRow(run.state)?.event.id).toBe(evt(3));
    run.keys("down");
    expect(eventsMode(run.state)).toBe("holding");
    expect(selectedRow(run.state)?.event.id).toBe(evt(2));
    run.activity(event({ id: evt(7) }));
    expect(selectedRow(run.state)?.event.id).toBe(evt(2));
    expect(liveRows(run.state).fresh).toBe(1);
    run.keys("up");
    expect(selectedRow(run.state)?.event.id).toBe(evt(3));
    run.keys("up");
    expect(eventsMode(run.state)).toBe("live");
    expect(selectedRow(run.state)?.event.id).toBe(evt(7));
    run.keys("G");
    expect(selectedRow(run.state)?.event.id).toBe(evt(1));
    run.keys("home");
    expect(eventsMode(run.state)).toBe("live");
  });
});

describe("r: replay what's selected (spec §7.2, ADR-0036 §10)", () => {
  it("replays an app's, an event's or a rule's failed calls with the current rules", () => {
    const selects = [
      world().keys("r"),
      world().keys("2", "down", "r"),
      world().keys("3", "down", "r"),
    ].map((run) => run.take().effects);
    expect(selects).toEqual([
      [
        {
          type: "replay",
          request: { select: { app: "shop" }, against: "current" },
          scope: { kind: "app", app: "shop" },
        },
      ],
      [
        {
          type: "replay",
          request: { select: { ids: [evt(2)] }, against: "current" },
          scope: { kind: "event", id: evt(2) },
        },
      ],
      [
        {
          type: "replay",
          request: {
            select: { rule: "invoice-to-budget" },
            against: "current",
          },
          scope: { kind: "rule", rule: "invoice-to-budget" },
        },
      ],
    ]);
  });

  it("runs one at a time", () => {
    const run = world().keys("r");
    run.take();
    run.keys("r");
    expect(run.take().effects.map((e) => e.type)).toEqual(["wake"]);
    expect(toastText(run.state)).toBe(
      "A replay is running · wait for it to finish",
    );
  });
});

describe("o: open what's selected (spec §9)", () => {
  it.each([
    [[], `${HUB}/apps/shop`],
    [["2", "down"], `${HUB}/events?event=${evt(2)}`],
    [["3"], `${HUB}/rules?rule=invoice-on-order`],
  ])("after %j opens %s", (keys, url) => {
    const run = world().keys(...keys, "o");
    expect(run.take().effects[0]).toEqual({ type: "open", url });
  });

  it("shows the URL to copy when no browser can open here", () => {
    const run = world({ opener: false }).keys("o");
    expect(run.take().effects).toEqual([]);
    expect(toastText(run.state)).toBe(
      `Can't open a browser here · ${HUB}/apps/shop`,
    );
  });
});

describe("t and e on rules (spec §8.3, §8.4)", () => {
  it("t tests the selected rule, opening it, and runs again after each reload", () => {
    const run = world().keys("3", "down", "t");
    expect(rightView(run.state)).toEqual({
      kind: "rule",
      rule: "invoice-to-budget",
    });
    expect(run.state.test?.status).toBe("running");
    expect(run.take().effects).toEqual([
      { type: "preview", rule: "invoice-to-budget", file: FILE.file },
    ]);
    run.send({
      type: "preview-failed",
      rule: "invoice-to-budget",
      problem: "The hub couldn't preview",
    });
    expect(run.state.test?.status).toBe("failed");
    run.send({
      type: "applied",
      outcome: {
        kind: "applied",
        files: [FILE],
        saved: [FILE.path],
        changed: ["invoice-to-budget"],
        added: [],
        removed: [],
      },
    });
    expect(run.take().effects).toContainEqual({
      type: "preview",
      rule: "invoice-to-budget",
      file: FILE.file,
    });
    expect(run.state.test?.status).toBe("running");
  });

  it("t does nothing outside the rules", () => {
    expect(world().keys("t").take().effects).toEqual([]);
  });

  it("e opens the rule's file at its line, or the failed call's rule from an event", () => {
    expect(world().keys("3", "down", "e").take().effects).toEqual([
      { type: "edit", file: FILE.file, line: 9 },
    ]);
    expect(world().keys("2", "down", "e").take().effects).toEqual([
      { type: "edit", file: FILE.file, line: 9 },
    ]);
  });

  it("e without $VISUAL or $EDITOR says so, with the file and line", () => {
    const run = world({ editor: false }).keys("3", "e");
    expect(run.take().effects).toEqual([]);
    expect(toastText(run.state)).toBe(
      "Set $EDITOR to edit from here · rules/invoices.yaml:1",
    );
  });
});
