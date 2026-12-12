// The Pairing and tokens section's text and row logic (BORG-438 spec §2, §3).
import type { Token } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import {
  copyShortcut,
  countdown,
  localExpiry,
  spelled,
} from "../src/features/pairing/format.js";
import { lastUsed, shortDate } from "../src/pages/settings/format.js";
import { shownScopes, tokenRows } from "../src/pages/settings/tokens.js";

const now = new Date(2026, 11, 6, 15, 30).getTime();
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("lastUsed", () => {
  it.each([
    [null, "Never"],
    [ago(0), "just now"],
    [ago(59_999), "just now"],
    [ago(60_000), "1 min ago"],
    [ago(59 * 60_000), "59 min ago"],
    [ago(60 * 60_000), "1 h ago"],
    [ago(23 * 3_600_000 + 3_599_000), "23 h ago"],
    [new Date(2026, 10, 12, 9).toISOString(), "Nov 12"],
    [new Date(2025, 10, 12, 9).toISOString(), "Nov 12, 2025"],
  ])("%s reads %s", (iso, want) => {
    expect(lastUsed(iso, now)).toBe(want);
  });

  it("reads just now for a time a skewed clock puts in the future", () => {
    expect(lastUsed(ago(-5000), now)).toBe("just now");
  });
});

describe("shortDate", () => {
  it("adds the year only for another year", () => {
    expect(shortDate(new Date(2026, 0, 3).toISOString(), now)).toBe("Jan 3");
    expect(shortDate(new Date(2025, 11, 31).toISOString(), now)).toBe(
      "Dec 31, 2025",
    );
  });
});

describe("countdown", () => {
  it.each([
    [600_000, "10:00"],
    [599_001, "10:00"],
    [599_000, "9:59"],
    [61_000, "1:01"],
    [9_000, "0:09"],
    [1, "0:01"],
    [0, "0:00"],
    [-5, "0:00"],
  ])("%i ms left reads %s", (ms, want) => {
    expect(countdown(ms)).toBe(want);
  });
});

describe("localExpiry", () => {
  it("is the receive time plus the hub's lifetime, whatever the clocks say", () => {
    const code = {
      createdAt: "2026-12-06T15:20:15.091Z",
      expiresAt: "2026-12-06T15:30:15.091Z",
    };
    expect(localExpiry(1_000, code)).toBe(601_000);
  });
});

describe("spelled and copyShortcut", () => {
  it("spaces out the code for a screen reader", () => {
    expect(spelled("KPL-7Q4-M2X")).toBe("K P L - 7 Q 4 - M 2 X");
  });

  it("names the platform's shortcut", () => {
    expect(copyShortcut("MacIntel")).toBe("⌘C");
    expect(copyShortcut("Win32")).toBe("Ctrl+C");
    expect(copyShortcut("Linux x86_64")).toBe("Ctrl+C");
  });
});

const token = (id: string, app: string, createdAt: string): Token => ({
  id,
  kind: "app",
  app,
  prefix: "kpl_live_0000",
  scopes: ["actions:serve"],
  createdAt,
  lastUsedAt: null,
  serverCredential: null,
});

describe("tokenRows", () => {
  const a = token("tok_a", "budget", "2026-12-01T00:00:00.000Z");
  const b1 = token("tok_b1", "shop", "2026-12-01T00:00:00.000Z");
  const b2 = token("tok_b2", "shop", "2026-12-05T00:00:00.000Z");

  it("keeps a revoked token in its place after the list drops it", () => {
    const rows = tokenRows([a, b1], new Map([[b2.id, b2]]));
    expect(rows.map((r) => [r.token.id, r.revoked])).toEqual([
      ["tok_a", false],
      ["tok_b2", true],
      ["tok_b1", false],
    ]);
  });

  it("marks a revoked token that the list still holds", () => {
    const rows = tokenRows([a, b2, b1], new Map([[a.id, a]]));
    expect(rows.map((r) => r.revoked)).toEqual([true, false, false]);
  });
});

describe("shownScopes", () => {
  const scopes = (n: number) =>
    Array.from({ length: n }, (_, i) => `actions:call:app-${String(i)}`);

  it("shows up to 3 scopes", () => {
    expect(shownScopes(scopes(3), false)).toEqual({
      shown: scopes(3),
      hidden: 0,
    });
  });

  it("collapses more than 3 to 2, and shows all when expanded", () => {
    expect(shownScopes(scopes(10), false)).toEqual({
      shown: scopes(2),
      hidden: 8,
    });
    expect(shownScopes(scopes(10), true)).toEqual({
      shown: scopes(10),
      hidden: 8,
    });
  });
});
