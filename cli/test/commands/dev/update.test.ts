// What the model asks for and says as the hub's messages arrive (ADR-0036
// §5, §7, §10; spec cli-dev §8.5, §9).
import type {
  App,
  Replay,
  ReplaySkip,
  ReplayStarted,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import { plainText } from "../../../src/kit/index.js";
import {
  WAITING_READ_MS,
  appRows,
  statusBar,
  type State,
} from "../../../src/commands/dev/model/index.js";
import {
  RPL,
  Run,
  T0,
  app,
  attempt,
  config,
  event,
  evt,
  iso,
} from "./fixtures.js";
import { FILE, RULES, failed, invoiceToBudget, world } from "./world.js";

const toastText = (state: State) =>
  state.toast === null
    ? null
    : [
        plainText(state.toast.said.subject),
        ...state.toast.said.detail.map(plainText),
      ].join(" · ");

const APPS = [
  app("shop"),
  app("invoicer"),
  app("budget", { transport: { kind: "websocket" } }),
];
const withApp = (id: string, next: App) =>
  APPS.map((a) => (a.app === id ? next : a));

function checked<T>(def: string, body: T): T {
  expect(checkHubAPI(def, body)).toEqual([]);
  return body;
}

function replay(
  progress: Partial<Replay["progress"]>,
  failures: Replay["failures"] = [],
): Replay {
  return checked("Replay", {
    id: RPL,
    at: iso(T0 + 5000),
    actor: "operator",
    token: "tok_0123456789abcdef",
    against: "current",
    select: { app: "shop" },
    count: 3,
    progress: {
      pending: 0,
      sending: 0,
      delivered: 0,
      failed: 0,
      untracked: 0,
      ...progress,
    },
    failures,
  });
}

function started(skips: readonly (ReplaySkip["code"] | null)[]): ReplayStarted {
  return checked("ReplayStarted", {
    replay: replay({ pending: skips.filter((s) => s === null).length }),
    calls: skips.map((skip, i) => ({
      call: `call_${String(i).padStart(16, "0")}`,
      event: failed.id,
      receivedAt: failed.receivedAt,
      rule: "invoice-to-budget",
      app: "budget",
      action: "add_row",
      ruleSet: { from: 1, to: 1 },
      reason: "attempts_exhausted",
      attempts: 5,
      last: null,
      skip:
        skip === null
          ? null
          : {
              code: skip,
              problems: [
                { code: "schema", at: "/amount", message: "must be number" },
              ],
            },
    })),
  });
}

describe("the stream (ADR-0036 §5)", () => {
  it("a hub message brings it online and refetches everything shown", () => {
    const run = world().keys("2", "enter");
    run.send({ type: "stream-lost" });
    expect(statusBar(run.state).online).toBe(false);
    run.take();
    run.send({
      type: "stream",
      event: { kind: "hub", hub: { version: "0.2.0" } as never },
    });
    expect(statusBar(run.state).online).toBe(true);
    expect(run.take().effects).toEqual([
      { type: "read-apps" },
      { type: "read-rules" },
      { type: "read-page" },
      { type: "read-event", id: evt(3) },
    ]);
  });

  it("invalidate reads the topics named", () => {
    const run = world();
    run.send({
      type: "stream",
      event: { kind: "invalidate", topics: ["rules"] },
    });
    expect(run.take().effects).toEqual([{ type: "read-rules" }]);
    run.send({
      type: "stream",
      event: { kind: "invalidate", topics: ["apps", "rules"] },
    });
    expect(run.take().effects).toEqual([
      { type: "read-apps" },
      { type: "read-rules" },
    ]);
  });

  it("applies again when apps change after the hub refused the rules (ADR-0036 §7)", () => {
    const run = world().send({
      type: "applied",
      outcome: { kind: "refused", byHub: true, files: [FILE] },
    });
    run.take();
    run.send({
      type: "stream",
      event: { kind: "invalidate", topics: ["apps"] },
    });
    expect(run.take().effects).toEqual([
      { type: "read-apps" },
      { type: "apply", delayMs: 300 },
    ]);
  });

  it("a gap reads the newest page, which upserts like the stream", () => {
    const run = world();
    run.send({ type: "stream", event: { kind: "gap" } });
    expect(run.take().effects).toEqual([{ type: "read-page" }]);
    run.send({
      type: "page",
      events: [event({ id: evt(5) }), event({ id: evt(4) })],
    });
    expect(run.state.rows.rows.map((r) => r.event).slice(-2)).toEqual([
      evt(4),
      evt(5),
    ]);
    expect(run.take().transitions.map((t) => t.kind)).toEqual([
      "received",
      "not-routed",
      "received",
      "not-routed",
    ]);
  });

  it("re-reads the event open when its changes grow", () => {
    const run = world().keys("2", "down", "enter");
    run.take();
    run.activity(failed);
    expect(run.take().effects).toEqual([]);
    run.activity({ ...failed, changes: 6 });
    expect(run.take().effects).toEqual([{ type: "read-event", id: evt(2) }]);
  });

  it("a file saved asks for an apply after 300 ms", () => {
    expect(world().send({ type: "rules-saved" }).take().effects).toEqual([
      { type: "apply", delayMs: 300 },
    ]);
  });
});

describe("apps (spec §5, §8.5)", () => {
  it("reads the paired app every 5 s while it's waiting, then stops", () => {
    const run = new Run(
      config({ now: T0 + 2000, paired: { app: "shop", at: T0 + 1000 } }),
    );
    run.send({ type: "apps", apps: APPS });
    expect(appRows(run.state)[0]).toMatchObject({ state: "waiting" });
    run.take();
    run.later(WAITING_READ_MS - 1).send({ type: "tick" });
    expect(run.take().effects).not.toContainEqual({ type: "read-apps" });
    run.later(1).send({ type: "tick" });
    expect(run.take().effects).toContainEqual({ type: "read-apps" });
    run.send({
      type: "apps",
      apps: withApp(
        "shop",
        app("shop", {
          presence: { status: "online", lastSeenAt: iso(T0 + 6000) },
        }),
      ),
    });
    expect(run.take().transitions.map((t) => t.kind)).toEqual([
      "app-connected",
    ]);
    run.later(WAITING_READ_MS).send({ type: "tick" });
    expect(run.take().effects).not.toContainEqual({ type: "read-apps" });
  });

  it("an app going offline and coming back says so, with the calls it held", () => {
    const run = world();
    const offline = app("budget", {
      transport: { kind: "websocket" },
      presence: { status: "offline", lastSeenAt: iso(T0 + 4000) },
    });
    run.send({ type: "apps", apps: withApp("budget", offline) });
    expect(toastText(run.state)).toBe(
      "budget went offline · its calls wait until it's back",
    );
    run.activity(
      event({
        id: evt(6),
        app: "invoicer",
        event: "invoice.created",
        changes: 0,
        status: "pending",
        deliveries: [invoiceToBudget],
      }),
    );
    run.send({ type: "apps", apps: APPS });
    expect(toastText(run.state)).toBe(
      "budget is back online · 1 held call going out",
    );
    expect(
      run
        .take()
        .transitions.filter(
          (t) => t.kind === "app-offline" || t.kind === "app-back",
        ),
    ).toMatchObject([
      { kind: "app-offline", held: 0 },
      { kind: "app-back", held: 1 },
    ]);
  });

  it("a new version names the rules it breaks and pauses, leaving out a manual pause", () => {
    const run = world();
    run.send({
      type: "rules",
      set: RULES,
      states: [
        {
          rule: "invoice-on-order",
          state: "paused",
          pauses: [{ cause: "manual", at: iso(T0) } as never],
          pins: [],
          held: 0,
        },
      ],
    });
    const next = app("invoicer", {
      version: "2.0.0",
      digest: "2",
      contract: {
        version: "2.0.0",
        against: "1.0.0",
        breaking: 2,
        paused: ["invoice-on-order", "invoice-to-budget"],
      },
    });
    run.send({ type: "apps", apps: withApp("invoicer", next) });
    expect(toastText(run.state)).toBe(
      "invoicer v2.0.0 breaks 2 rules · paused invoice-to-budget",
    );
    expect(run.take().transitions).toMatchObject([
      {
        kind: "published",
        previous: "1.0.0",
        rules: 2,
        breaks: ["invoice-on-order", "invoice-to-budget"],
        paused: ["invoice-to-budget"],
      },
    ]);
  });

  it("a compatible version says how many rules use it, and reads it if it is selected", () => {
    const run = world();
    run.send({
      type: "apps",
      apps: withApp("shop", app("shop", { version: "1.1.0", digest: "3" })),
    });
    expect(toastText(run.state)).toBe(
      "shop published v1.1.0 · its 1 rule is compatible",
    );
    expect(run.take().effects).toContainEqual({
      type: "read-app",
      app: "shop",
      version: "1.1.0",
    });
  });
});

describe("applying rules (ADR-0036 §7, spec §8.2)", () => {
  it("names what changed, and nothing when nothing did", () => {
    const run = world();
    run.send({
      type: "applied",
      outcome: { kind: "unchanged", files: [FILE] },
    });
    expect(run.take()).toEqual({ effects: [], transitions: [] });
    run.send({
      type: "applied",
      outcome: {
        kind: "applied",
        files: [FILE],
        saved: [FILE.path],
        changed: [],
        added: ["a", "b"],
        removed: ["c"],
      },
    });
    expect(toastText(run.state)).toBe(
      "Applied rules/invoices.yaml · 2 added · 1 removed",
    );
    expect(run.take().transitions).toEqual([
      {
        kind: "rules-applied",
        at: T0 + 5000,
        files: [FILE.path],
        changed: [],
        added: ["a", "b"],
        removed: ["c"],
      },
    ]);
  });

  it("a rule the hub would break says which", () => {
    const run = world().send({
      type: "applied",
      outcome: {
        kind: "refused",
        byHub: true,
        files: [
          {
            ...FILE,
            problems: [
              {
                line: 9,
                column: 1,
                code: "rule_incompatible",
                at: "/call",
                rule: "invoice-to-budget",
                message: "budget.add_row needs amount",
              },
            ],
          },
        ],
      },
    });
    expect(toastText(run.state)).toBe(
      "invoice-to-budget would break · budget.add_row needs amount",
    );
    expect(run.state.rules.refusedByHub).toBe(true);
  });
});

describe("replays (ADR-0036 §10, spec §7.2)", () => {
  it("polls a started replay until it is done, then says how it went", () => {
    const run = world().keys("r");
    run.take();
    run.send({ type: "replay-started", started: started([null, null, null]) });
    expect(toastText(run.state)).toBe("Replaying 3 calls to budget.add_row");
    expect(run.take().effects).toContainEqual({
      type: "poll-replay",
      id: RPL,
      delayMs: 500,
    });
    run.later(500).send({
      type: "replay-progress",
      replay: replay({ sending: 1, delivered: 2 }),
    });
    expect(run.take().effects).toEqual([
      { type: "poll-replay", id: RPL, delayMs: 500 },
    ]);
    run
      .later(700)
      .send({ type: "replay-progress", replay: replay({ delivered: 3 }) });
    expect(toastText(run.state)).toBe(
      "Delivered 3 of 3 replayed calls in 1.2s",
    );
    expect(run.state.replay).toBeNull();
  });

  it("says when calls failed again", () => {
    const run = world().keys("r");
    run.send({ type: "replay-started", started: started([null, null, null]) });
    run.send({
      type: "replay-progress",
      replay: replay({ delivered: 1, failed: 2 }, [
        {
          call: "call_0000000000000001",
          event: failed.id,
          app: "budget",
          action: "add_row",
          reason: "not_retryable",
          last: {
            ...attempt(6, T0 + 5100, { outcome: "app_error" }),
            httpStatus: 500,
          },
        },
      ]),
    });
    expect(toastText(run.state)).toMatch(/^2 of 3 replayed calls failed again/);
    expect(run.state.toast?.until).toBeNull();
  });

  it("says what it skipped, and stops when nothing went", () => {
    const run = world().keys("r");
    run.send({ type: "replay-started", started: started(["map_failed"]) });
    expect(toastText(run.state)).toBe(
      "1 call can't be replayed · the current map of invoice-to-budget fails on it",
    );
    expect(run.state.replay).toBeNull();
    expect(run.take().effects).not.toContainEqual(
      expect.objectContaining({ type: "poll-replay" }),
    );
  });

  it.each([
    ["nothing_to_replay", "Nothing to replay for shop"],
    [
      "replay_too_large",
      "More failed calls than one replay takes · o opens the Events page",
    ],
    ["forbidden", "Couldn't replay · The token can't replay"],
  ])("refused with %s says %j", (code, words) => {
    const run = world().keys("r");
    run.send({
      type: "replay-refused",
      code,
      problem: "The token can't replay",
    });
    expect(toastText(run.state)).toBe(words);
    expect(run.state.replay).toBeNull();
  });
});
