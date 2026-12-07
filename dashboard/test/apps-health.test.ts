import { describe, expect, it } from "vitest";
import {
  ago,
  connectedVia,
  duration,
  perMinute,
  plural,
} from "../src/features/apps/format.js";
import {
  clusters,
  groupApps,
  NO_GROUP,
  OTHER,
} from "../src/features/apps/groups.js";
import {
  appHealth,
  compareHealth,
  contractWords,
  isFailing,
  shortText,
} from "../src/features/apps/health.js";
import { joinApps, scopeUnion } from "../src/features/apps/view.js";
import { anApp, iso, MIN, NOW, someTraffic, trafficOf } from "./data.js";
import { token } from "./hub-api.js";

const offline = (id: string, minutes: number) =>
  anApp(id, {
    presence: { status: "offline", lastSeenAt: iso(NOW - minutes * MIN) },
  });

const pausing = (id: string, paused: string[], patch = {}) =>
  anApp(id, {
    contract: { version: "3.1.0", against: "3.0.2", breaking: 4, paused },
    ...patch,
  });

describe("appHealth: one state, the first that matches (spec §1)", () => {
  it("a contract that pauses rules is rank 0, over offline (ADR-0022 §10)", () => {
    const h = appHealth(
      pausing("budget", ["a", "b"], {
        presence: { status: "offline", lastSeenAt: iso(NOW - MIN) },
      }),
      someTraffic("budget", { failingCalls: 3 }),
      NOW,
    );
    expect(h.state).toBe("contract");
    expect(h.rank).toBe(0);
    expect(h.needsAttention).toBe(true);
    expect(isFailing(h)).toBe(true);
    expect(h.contract?.paused).toEqual(["a", "b"]);
    expect(shortText(h, "http", "chip")).toBe("contract failing");
    expect(shortText(h, "http", "label")).toBe(
      "contract failing, 2 rules paused",
    );
    expect(shortText(h, "http", "list")).toBe(
      "contract failing · 2 rules paused",
    );
    // It is told while traffic loads too.
    expect(appHealth(pausing("b", ["a"]), undefined, NOW).state).toBe(
      "contract",
    );
  });

  it("a checked contract that pauses nothing isn't a state", () => {
    const h = appHealth(pausing("budget", []), someTraffic("budget"), NOW);
    expect(h.state).toBe("healthy");
    expect(h.contract).toBeUndefined();
  });

  it("words a failing contract as the boards do", () => {
    const two = {
      version: "3.1.0",
      against: "3.0.2",
      breaking: 4,
      paused: ["a", "b"],
    };
    expect(contractWords.title(two)).toBe(
      "✕ Contract v3.1.0 has 4 breaking changes",
    );
    expect(contractWords.text(two)).toBe(
      "Compared with v3.0.2. 2 rules are paused until it is fixed.",
    );
    expect(contractWords.attention("budget", two)).toBe(
      "budget contract v3.1.0 is breaking",
    );
    expect(contractWords.paused(two)).toBe("2 rules paused");
    expect(contractWords.review(two)).toBe(
      "Review the 4 changes in the Audit log →",
    );
    const one = { ...two, breaking: 1, paused: ["a"] };
    expect(contractWords.title(one)).toBe(
      "✕ Contract v3.1.0 has 1 breaking change",
    );
    expect(contractWords.text(one)).toBe(
      "Compared with v3.0.2. 1 rule is paused until it is fixed.",
    );
    expect(contractWords.paused(one)).toBe("1 rule paused");
    expect(contractWords.review(one)).toBe(
      "Review the change in the Audit log →",
    );
    expect(contractWords.title({ ...two, breaking: 1204 })).toBe(
      "✕ Contract v3.1.0 has 1,204 breaking changes",
    );
  });

  it("offline wins over failing calls", () => {
    const h = appHealth(
      offline("crm", 12),
      someTraffic("crm", { failingCalls: 3 }),
      NOW,
    );
    expect(h.state).toBe("offline");
    expect(h.needsAttention).toBe(true);
    expect(shortText(h, "http", "list")).toBe("offline 12 min");
  });

  it("calls failing", () => {
    const h = appHealth(
      anApp("budget"),
      someTraffic("budget", { failingCalls: 3 }),
      NOW,
    );
    expect(h.state).toBe("failing");
    expect(h.needsAttention).toBe(true);
    expect(shortText(h, "http", "chip")).toBe("3 failing");
    expect(shortText(h, "http", "label")).toBe("3 failing calls");
    expect(
      shortText(
        appHealth(anApp("b"), someTraffic("b", { failingCalls: 1 }), NOW),
        "http",
        "list",
      ),
    ).toBe("1 failing call");
  });

  it("newly paired: first seen under 24 h ago and never called", () => {
    const app = anApp("notes", { firstSeenAt: iso(NOW - 3 * MIN) });
    const h = appHealth(app, someTraffic("notes", { lastCallAt: null }), NOW);
    expect(h.state).toBe("new");
    expect(h.needsAttention).toBe(false);
    expect(shortText(h, "websocket", "chip")).toBe("paired 3 min");
    expect(shortText(h, "websocket", "label")).toBe("paired 3 min ago");
    const later = appHealth(
      anApp("notes", { firstSeenAt: iso(NOW - 24 * 60 * MIN) }),
      someTraffic("notes", { lastCallAt: null }),
      NOW,
    );
    expect(later.state).toBe("quiet");
  });

  it("no traffic yet, and no calls in 7 days", () => {
    const quiet = appHealth(
      anApp("a"),
      someTraffic("a", { lastCallAt: null }),
      NOW,
    );
    expect(quiet.state).toBe("quiet");
    expect(shortText(quiet, "http", "list")).toBe("no calls yet");
    const old = appHealth(
      anApp("a", { firstSeenAt: iso(NOW - 8 * 24 * 60 * MIN) }),
      someTraffic("a", { lastCallAt: null }),
      NOW,
    );
    expect(shortText(old, "http", "list")).toBe("no calls in 7 days");
    expect(shortText(old, "http", "chip")).toBe("no calls");
  });

  it("healthy says its rate and kind in lists, its kind on chips", () => {
    const h = appHealth(
      anApp("shop"),
      someTraffic("shop", { callsPerMinute: 42.4 }),
      NOW,
    );
    expect(h.state).toBe("healthy");
    expect(shortText(h, "http", "list")).toBe("42/min · web app");
    expect(shortText(h, "mcp", "chip")).toBe("mcp server");
    expect(shortText(h, "mcp", "label")).toBe("mcp server");
  });

  it("while traffic loads, only offline can be told", () => {
    expect(appHealth(anApp("a"), undefined, NOW).state).toBe("healthy");
    expect(appHealth(offline("a", 1), undefined, NOW).state).toBe("offline");
  });
});

describe("compareHealth: problems first, then busiest", () => {
  const rank = (
    apps: Parameters<typeof joinApps>[0],
    t: Parameters<typeof joinApps>[1],
  ) => joinApps(apps, t, [], NOW).map((v) => v.id);

  it("orders by rank, then the tie-breaks", () => {
    const apps = [
      anApp("healthy-slow"),
      anApp("healthy-busy"),
      pausing("one-paused", ["a"]),
      pausing("two-paused", ["a", "b"]),
      offline("fleet", 3),
      offline("old-crm", 12),
      anApp("budget"),
      anApp("ledger"),
      anApp("fresh", { firstSeenAt: iso(NOW - MIN) }),
      anApp("quiet"),
      anApp("a-busy"),
    ];
    const traffic = trafficOf([
      someTraffic("healthy-slow", { callsPerMinute: 1 }),
      someTraffic("healthy-busy", { callsPerMinute: 90 }),
      someTraffic("a-busy", { callsPerMinute: 90 }),
      someTraffic("budget", { failingCalls: 3 }),
      someTraffic("ledger", { failingCalls: 1 }),
      someTraffic("fresh", { lastCallAt: null }),
      someTraffic("quiet", { lastCallAt: null }),
    ]);
    expect(rank(apps, traffic)).toEqual([
      "two-paused",
      "one-paused",
      "old-crm",
      "fleet",
      "budget",
      "ledger",
      "fresh",
      "quiet",
      "a-busy",
      "healthy-busy",
      "healthy-slow",
    ]);
  });

  it("is a total order", () => {
    const a = { id: "a", health: appHealth(anApp("a"), undefined, NOW) };
    const b = { id: "b", health: appHealth(anApp("b"), undefined, NOW) };
    expect(compareHealth(a, b)).toBeLessThan(0);
    expect(compareHealth(b, a)).toBeGreaterThan(0);
    expect(compareHealth(a, a)).toBe(0);
  });
});

describe("format", () => {
  it("writes durations as the spec does", () => {
    expect(duration(-5_000)).toBe("just now");
    expect(duration(59_999)).toBe("just now");
    expect(duration(12 * MIN)).toBe("12 min");
    expect(duration(3 * 60 * MIN)).toBe("3 h");
    expect(duration(2 * 24 * 60 * MIN)).toBe("2 d");
    expect(ago(30_000)).toBe("just now");
    expect(ago(3 * MIN)).toBe("3 min ago");
  });

  it("writes calls per minute as an integer, <1, with separators", () => {
    expect(perMinute(0)).toBe("0");
    expect(perMinute(0.2)).toBe("<1");
    expect(perMinute(41.6)).toBe("42");
    expect(perMinute(4543)).toBe("4,543");
  });

  it("writes one or many of a thing, with separators", () => {
    expect(plural(0, "app")).toBe("0 apps");
    expect(plural(1, "app")).toBe("1 app");
    expect(plural(2, "app")).toBe("2 apps");
    expect(plural(1, "failing call")).toBe("1 failing call");
    expect(plural(1200, "failing call")).toBe("1,200 failing calls");
    expect(plural(2, "match", "matches")).toBe("2 matches");
  });

  it("says how each kind connects", () => {
    expect(connectedVia(anApp("shop"))).toBe("HTTP · shop.example");
    expect(
      connectedVia(anApp("notes", { transport: { kind: "websocket" } })),
    ).toBe("WebSocket, dials out");
    expect(
      connectedVia(
        anApp("m", { transport: { kind: "mcp", url: "https://m.example" } }),
      ),
    ).toBe("MCP · m.example");
    expect(connectedVia(anApp("mailer", { transport: { kind: "mcp" } }))).toBe(
      "MCP · stdio, run by the hub",
    );
  });
});

describe("joinApps and scopeUnion", () => {
  it("joins traffic and the union of active tokens' scopes", () => {
    const views = joinApps(
      [anApp("shop"), anApp("notes")],
      trafficOf([someTraffic("shop", { callsPerMinute: 7 })]),
      [
        token("shop", { scopes: ["events:publish", "actions:serve"] }, 1),
        token("shop", { scopes: ["actions:serve", "contracts:publish"] }, 2),
      ],
      NOW,
    );
    const shop = views.find((v) => v.id === "shop");
    const notes = views.find((v) => v.id === "notes");
    expect(shop?.scopes).toEqual([
      "actions:serve",
      "contracts:publish",
      "events:publish",
    ]);
    expect(shop?.health.callsPerMinute).toBe(7);
    expect(notes?.scopes).toEqual([]);
    expect(notes?.traffic).toBeUndefined();
  });

  it("leaves scopes undefined while tokens load", () => {
    expect(joinApps([anApp("a")], undefined, undefined, NOW)[0]?.scopes).toBe(
      undefined,
    );
    expect(scopeUnion([]).size).toBe(0);
  });
});

describe("groupApps and clusters (spec §2b)", () => {
  const views = (apps: ReturnType<typeof anApp>[]) =>
    joinApps(apps, undefined, undefined, NOW);

  it("groups by the manifest's group, with No group last", () => {
    const g = groupApps(
      views([
        anApp("a", { group: "Sales" }),
        anApp("b"),
        anApp("c", { group: "Finance" }),
        anApp("d", { group: "Finance" }),
      ]),
    );
    expect(g.by).toBe("group");
    expect(g.groups.map((x) => [x.name, x.apps.length])).toEqual([
      ["Finance", 2],
      ["Sales", 1],
      [NO_GROUP, 1],
    ]);
  });

  it("falls back to kind when no app has a group", () => {
    const g = groupApps(
      views([
        anApp("a"),
        anApp("b", { transport: { kind: "websocket" } }),
        anApp("c", { transport: { kind: "mcp", url: "https://c.example" } }),
      ]),
    );
    expect(g.by).toBe("kind");
    expect(g.groups.map((x) => x.name)).toEqual([
      "Desktop apps",
      "MCP servers",
      "Web apps",
    ]);
  });

  it("keeps 5 largest groups and merges the rest into Other", () => {
    const apps = ["A", "B", "C", "D", "E", "F", "G", "H", "I"].flatMap(
      (name, i) =>
        Array.from({ length: i + 1 }, (_, k) =>
          anApp(`${name.toLowerCase()}-${String(k)}`, { group: name }),
        ),
    );
    const c = clusters(groupApps(views(apps)).groups);
    expect(c.map((x) => x.name)).toEqual([
      "E",
      "F",
      "G",
      "H",
      "I",
      "Other (4 groups)",
    ]);
    const other = c[5];
    expect(other?.key).toBe(OTHER);
    expect(other?.apps).toHaveLength(1 + 2 + 3 + 4);
    expect(other?.groupOf?.get("d-0")).toBe("D");
  });
});
