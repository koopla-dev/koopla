// The e2e script's fixture hubs send only bodies the contract allows.
import { checkHubAPI, checkManifest } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import {
  boardEvents,
  brokenContract,
  eightApps,
  emptyHub,
  longChips,
  longData,
  longEvents,
  LONG_ID,
  noEvents,
  sixtyApps,
  streamedEvent,
} from "../e2e/fixtures.ts";
import {
  auditReplays,
  boardAudit,
  emptyAudit,
  LONG_AUDIT_APP,
  linkAudit,
  longAudit,
  replayAudit,
  webhooks,
} from "../e2e/audit-fixtures.ts";
import { AFTER_RULES, BEFORE_RULES, RULES } from "../e2e/contracts-fixtures.ts";
import { FakeRules, noRules, rulesBoard } from "../e2e/rules-fixtures.ts";

const NOW = Date.UTC(2026, 11, 6, 15, 20, 0);

describe.each([
  ["8 apps", eightApps(NOW), 8],
  ["8 apps with a broken contract", brokenContract(NOW), 8],
  ["60 apps", sixtyApps(NOW), 60],
  ["long data", longData(NOW), 12],
  ["long chips", longChips(NOW), 3],
  ["empty", emptyHub(NOW), 0],
])("the %s hub", (_, hub, n) => {
  it("has the apps it says", () => {
    expect(hub.apps).toHaveLength(n);
  });

  it("sends bodies hub-api.schema.json allows", () => {
    expect(checkHubAPI("AppList", { apps: hub.apps })).toEqual([]);
    expect(checkHubAPI("Traffic", hub.traffic)).toEqual([]);
    expect(checkHubAPI("TokenList", { tokens: hub.tokens })).toEqual([]);
    expect(checkHubAPI("RuleSet", hub.rules)).toEqual([]);
    for (const detail of Object.values(hub.manifests)) {
      expect(checkHubAPI("ManifestDetail", detail)).toEqual([]);
      expect(checkManifest(detail.manifest).ok).toBe(true);
    }
  });
});

it("gives every rule its traffic, and the 60 apps hub the lanes and more", () => {
  for (const hub of [eightApps(NOW), sixtyApps(NOW), longData(NOW)]) {
    expect(hub.traffic.rules.map((r) => r.rule)).toEqual(
      hub.rules.rules.map((r) => r.rule),
    );
  }
  expect(sixtyApps(NOW).rules.rules).toHaveLength(70);
});

it("uses a 63-character id", () => {
  expect(LONG_ID).toHaveLength(63);
});

describe.each([
  ["board", boardEvents(NOW), 64],
  ["long data", longEvents(NOW), 12],
  ["empty", noEvents(NOW), 0],
])("the %s events", (_, fixture, n) => {
  it("has the events it says, newest first, each with its detail", () => {
    expect(fixture.events).toHaveLength(n);
    const ids = fixture.events.map((e) => e.id);
    expect(ids).toEqual([...ids].sort().reverse());
    expect(Object.keys(fixture.details).sort()).toEqual([...ids].sort());
  });

  it("sends bodies hub-api.schema.json allows", () => {
    expect(
      checkHubAPI("EventPage", { events: fixture.events, next: null }),
    ).toEqual([]);
    for (const detail of Object.values(fixture.details))
      expect(checkHubAPI("EventDetail", detail)).toEqual([]);
    for (const stats of Object.values(fixture.stats))
      expect(checkHubAPI("EventStats", stats)).toEqual([]);
  });
});

describe.each([
  ["board", boardAudit(NOW), 11],
  ["long data", longAudit(NOW), 3],
  ["replay", replayAudit(NOW), 4],
  ["link", linkAudit(NOW), 6],
  ["empty", emptyAudit(), 0],
])("the %s audit log", (_, fixture, n) => {
  it("has the entries it says, newest first, chained", () => {
    expect(fixture.entries).toHaveLength(n);
    const seqs = fixture.entries.map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => n - i));
    fixture.entries.slice(0, -1).forEach((e, i) => {
      expect(e.prev).toBe(fixture.entries[i + 1]?.hash);
    });
  });

  it("sends bodies hub-api.schema.json allows", () => {
    expect(
      checkHubAPI("AuditPage", { entries: fixture.entries, next: null }),
    ).toEqual([]);
    expect(checkHubAPI("AuditStats", fixture.stats)).toEqual([]);
    expect(checkHubAPI("AuditWebhook", fixture.webhook)).toEqual([]);
  });
});

it("has audit webhooks hub-api.schema.json allows", () => {
  for (const w of Object.values(webhooks(NOW)))
    expect(checkHubAPI("AuditWebhook", w)).toEqual([]);
  expect(LONG_AUDIT_APP).toHaveLength(63);
});

it("has replays hub-api.schema.json allows, one for each replay entry", () => {
  const replays = auditReplays(NOW);
  for (const r of Object.values(replays))
    expect(checkHubAPI("Replay", r)).toEqual([]);
  for (const e of [...boardAudit(NOW).entries, ...replayAudit(NOW).entries])
    if (e.action === "replay.started")
      expect(replays[String(e.detail?.["replay"])]).toBeDefined();
});

it("streams activity messages hub-api.schema.json allows", () => {
  const events = Array.from({ length: 13 }, (_, i) =>
    streamedEvent(NOW + i * 20, i),
  );
  expect(checkHubAPI("ActivityMessage", { type: "activity", events })).toEqual(
    [],
  );
  expect(new Set(events.map((e) => e.id)).size).toBe(13);
});

it("has a 1 MB payload and a 63-character app in the long data", () => {
  const long = longEvents(NOW);
  const big = long.details[long.ids.bigPayload];
  expect(JSON.stringify(big?.payload).length).toBeGreaterThan(1_000_000);
  expect(long.events.find((e) => e.id === long.ids.longApp)?.app).toBe(LONG_ID);
});

describe("the Contracts e2e hub", () => {
  it.each(
    [...BEFORE_RULES, ...AFTER_RULES].map((m) => [m["app"], m["version"], m]),
  )("publishes %s %s as a valid manifest", (_, __, m) => {
    expect(checkManifest(m).ok).toBe(true);
  });

  it("applies rules the hub API allows", () => {
    expect(
      checkHubAPI("RuleSetRequest", { commit: "main@4f2a91c", rules: RULES }),
    ).toEqual([]);
  });
});

describe.each([
  ["board", rulesBoard(NOW)],
  ["empty", noRules(NOW)],
])("the %s Rules hub", (_, fixture) => {
  const fake = new FakeRules(fixture, NOW);
  const get = (path: string) => fake.answer("GET", `http://hub${path}`, null);

  it("sends bodies hub-api.schema.json allows", () => {
    const bodies: [string, string][] = [
      ["AppList", "/api/v1/apps"],
      ["Traffic", "/api/v1/traffic"],
      ["RuleSet", "/api/v1/rules"],
      ["RuleStates", "/api/v1/rules/state"],
      ["RuleDrafts", "/api/v1/rule-drafts"],
      ["RuleRevisions", "/api/v1/rules/revisions?rule=invoice-on-order"],
      ["EventPage", "/api/v1/events?on=shop.order.paid&limit=10"],
    ];
    for (const [def, path] of bodies)
      expect(checkHubAPI(def, get(path)?.body), path).toEqual([]);
    for (const [app, versions] of Object.entries(fixture.versions)) {
      expect(
        checkHubAPI("ManifestList", get(`/api/v1/apps/${app}/manifests`)?.body),
      ).toEqual([]);
      for (const v of versions) {
        expect(checkHubAPI("ManifestDetail", v)).toEqual([]);
        expect(checkManifest(v.manifest).ok).toBe(true);
      }
    }
    for (const detail of Object.values(fixture.hub.manifests))
      expect(checkManifest(detail.manifest).ok, detail.app).toBe(true);
    for (const r of fixture.hub.rules.rules) {
      const preview = fake.preview({ rule: r.definition, sample: "one" });
      expect(checkHubAPI("RulePreview", preview), r.rule).toEqual([]);
    }
  });

  it("gives every rule a state and its traffic", () => {
    const ids = fixture.hub.rules.rules.map((r) => r.rule);
    expect(fixture.states.map((s) => s.rule)).toEqual(ids);
    expect(fixture.hub.traffic.rules.map((r) => r.rule).sort()).toEqual(
      [...ids].sort(),
    );
  });
});

it("seeds the Rules board with every status it shows", () => {
  const board = rulesBoard(NOW);
  const paused = board.states.filter((s) => s.state === "paused");
  expect(paused.map((s) => s.pauses[0]?.cause).sort()).toEqual([
    "contract",
    "manual",
  ]);
  expect(board.states.some((s) => s.pins.length > 0)).toBe(true);
  expect(board.drafts.map((d) => d.stale)).toEqual([false, true]);
  const last = board.hub.traffic.rules.map((t) => t.lastCall);
  expect(last.some((c) => c?.retrying === true)).toBe(true);
  expect(
    last.some((c) => c !== null && c.outcome !== "ok" && !c.retrying),
  ).toBe(true);
  expect(board.hub.rules.rules.some((r) => r.rule === LONG_ID)).toBe(true);
});
