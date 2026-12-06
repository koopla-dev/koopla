// Builders for the API's bodies, for tests of the pages and features.
import type { App, AppTraffic, Traffic } from "@koopla/spec/types";

/** The tests' clock: 2026-12-06 15:20:00 UTC. */
export const NOW = Date.UTC(2026, 11, 6, 15, 20, 0);

export const iso = (ms: number) => new Date(ms).toISOString();
export const MIN = 60_000;

/** A registered app. firstSeenAt is two days before NOW. */
export function anApp(id: string, patch: Partial<App> = {}): App {
  return {
    app: id,
    firstSeenAt: iso(NOW - 2 * 24 * 60 * MIN),
    transport: { kind: "http", url: `https://${id}.example/koopla` },
    presence: { status: "online", lastSeenAt: iso(NOW - 10_000) },
    current: {
      app: id,
      version: "1.0.0",
      digest: `sha256:${"0".repeat(64)}`,
      publishedAt: iso(NOW - 2 * 24 * 60 * MIN),
      actions: 2,
      events: 1,
    },
    ...patch,
  };
}

/** An app's traffic: busy and healthy unless patched. */
export function someTraffic(
  app: string,
  patch: Partial<AppTraffic> = {},
): AppTraffic {
  return {
    app,
    callsPerMinute: 10,
    lastHour: { bucketSeconds: 300, counts: Array<number>(12).fill(50) },
    failingCalls: 0,
    lastFailure: null,
    lastCallAt: iso(NOW - 5_000),
    ...patch,
  };
}

/** A traffic body over these apps' traffic. */
export function trafficOf(apps: AppTraffic[]): Traffic {
  return {
    at: iso(NOW),
    hub: {
      callsPerMinute: apps.reduce((n, a) => n + a.callsPerMinute, 0),
      lastHour: { bucketSeconds: 60, counts: Array<number>(60).fill(10) },
    },
    apps,
  };
}
