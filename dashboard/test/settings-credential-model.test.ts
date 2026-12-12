// The bearer token's rules and words that need no rendering
// (design/specs/dashboard-settings-server-credential.md §1, §3.2, §3.4).
import { describe, expect, it } from "vitest";
import {
  bearerProblem,
  hostOf,
  listedSentence,
  originOf,
  pausedSentence,
  savedAnnouncement,
} from "../src/pages/settings/credential.js";
import { servingTokens } from "../src/pages/settings/tokens.js";
import { ciToken, mcpSync, token } from "./hub-api.js";

describe("servingTokens: the hub's ServingToken rule (ADR-0030 §4)", () => {
  const mcp = (app: string) => app === "mailer";
  const serve = (n: number, createdAt: string, scopes = ["actions:serve"]) =>
    token("mailer", { scopes, createdAt }, n);

  it("picks none when the app has no token", () => {
    expect(servingTokens([token("budget", {}, 1)], mcp)).toEqual(new Set());
  });

  it("picks the only token", () => {
    const one = serve(1, "2026-12-07T09:00:00.000Z");
    expect(servingTokens([one], mcp)).toEqual(new Set([one.id]));
  });

  it("picks the newest of several", () => {
    const old = serve(1, "2026-12-01T09:00:00.000Z");
    const recent = serve(2, "2026-12-07T09:00:00.000Z");
    expect(servingTokens([old, recent], mcp)).toEqual(new Set([recent.id]));
    expect(servingTokens([recent, old], mcp)).toEqual(new Set([recent.id]));
  });

  it("breaks a tie by the greater id, as the hub's ServingToken does", () => {
    const a = serve(1, "2026-12-07T09:00:00.000Z");
    const b = serve(2, "2026-12-07T09:00:00.000Z");
    expect(servingTokens([b, a], mcp)).toEqual(new Set([b.id]));
    expect(servingTokens([a, b], mcp)).toEqual(new Set([b.id]));
  });

  it("skips a token without actions:serve, and every CI token", () => {
    const noServe = serve(1, "2026-12-09T09:00:00.000Z", ["events:publish"]);
    const ci = { ...ciToken("mailer").token, scopes: ["actions:serve"] };
    const older = serve(2, "2026-12-01T09:00:00.000Z");
    expect(servingTokens([noServe, ci, older], mcp)).toEqual(
      new Set([older.id]),
    );
  });

  it("leaves out a revoked token: the caller passes only active ones", () => {
    const recent = serve(2, "2026-12-07T09:00:00.000Z");
    expect(servingTokens([], mcp)).toEqual(new Set());
    expect(servingTokens([recent], mcp)).toEqual(new Set([recent.id]));
  });

  it("picks nothing for an app that isn't an MCP server with a url", () => {
    expect(
      servingTokens([token("shop", { scopes: ["actions:serve"] }, 3)], mcp),
    ).toEqual(new Set());
  });
});

describe("hosts, as the CLI shows addresses", () => {
  it("drops https:// and keeps any other scheme and the port", () => {
    expect(hostOf("https://mailer.acme.internal")).toBe("mailer.acme.internal");
    expect(hostOf("https://mailer.acme.internal:8443")).toBe(
      "mailer.acme.internal:8443",
    );
    expect(hostOf("http://127.0.0.1:4101")).toBe("http://127.0.0.1:4101");
  });

  it("takes the origin of an app's url", () => {
    expect(originOf("https://mailer.acme.internal/mcp")).toBe(
      "https://mailer.acme.internal",
    );
    expect(originOf("not a url")).toBeUndefined();
  });
});

describe("bearerProblem (spec §3.2)", () => {
  it.each([
    ["", "Paste the bearer token first."],
    ["Bearer abc", 'Paste the token alone, without "Bearer " in front.'],
    ["bEARER\tabc", 'Paste the token alone, without "Bearer " in front.'],
    [
      "abc def",
      "That isn't a bearer token: it has spaces or characters a header can't carry.",
    ],
    [
      "tök",
      "That isn't a bearer token: it has spaces or characters a header can't carry.",
    ],
    [
      "a".repeat(4097),
      "That's longer than a bearer token can be (4,096 characters).",
    ],
  ])("refuses %j", (value, message) => {
    expect(bearerProblem(value)).toBe(message);
  });

  it("accepts 1 to 4,096 visible ASCII characters", () => {
    expect(bearerProblem("a")).toBeUndefined();
    expect(bearerProblem("a".repeat(4096))).toBeUndefined();
    expect(bearerProblem("!~eyJ.hb-_+/=")).toBeUndefined();
    expect(bearerProblem("Bearer")).toBeUndefined();
  });
});

describe("what a save says (spec §3.4)", () => {
  it("counts the tools, with or without a change", () => {
    expect(listedSentence(mcpSync("mailer"))).toBe(
      "The server listed its 2 tools, with no change.",
    );
    expect(listedSentence(mcpSync("mailer", { tools: 1 }))).toBe(
      "The server listed its 1 tool, with no change.",
    );
    expect(
      savedAnnouncement(
        "mailer",
        mcpSync("mailer", { outcome: "published", version: "1.0.1", tools: 3 }),
      ),
    ).toBe(
      "Bearer token for mailer saved. The server listed 3 tools, published as mailer@1.0.1.",
    );
  });

  it("pluralises the paused rules", () => {
    expect(pausedSentence("mailer", 1)).toBe(
      "That version paused 1 rule that calls mailer, and its events are held until it's fixed.",
    );
    expect(pausedSentence("mailer", 2)).toBe(
      "That version paused 2 rules that call mailer, and their events are held until they're fixed.",
    );
  });
});
