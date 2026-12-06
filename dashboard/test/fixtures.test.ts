// The e2e script's fixture hubs send only bodies the contract allows.
import { checkHubAPI, checkManifest } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import {
  eightApps,
  emptyHub,
  longChips,
  longData,
  LONG_ID,
  sixtyApps,
} from "../e2e/fixtures.ts";

const NOW = Date.UTC(2026, 11, 6, 15, 20, 0);

describe.each([
  ["8 apps", eightApps(NOW), 8],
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
