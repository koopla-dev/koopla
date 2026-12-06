// The fixtures in spec/fixtures/signatures test callsig through the
// conformance runner. These tests cover what a fixture can't: thrown errors,
// other header and body types, and timestamps the spec refuses although some
// Standard Webhooks libraries read them. They also check every fixture with
// the official standardwebhooks library (ADR-0009 §8), so "Standard Webhooks
// compatible" stays true.
import { readdirSync, readFileSync } from "node:fs";
import { WebhookAsymmetric, WebhookAsymmetricSigner } from "standardwebhooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Header,
  InvalidKeyError,
  InvalidMessageError,
  sign,
  verify,
  VerifyCode,
} from "../src/callsig.js";

// The key of spec/fixtures/signatures/valid/request.json, made up for the
// fixtures.
const secretKey = "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";
const publicKey = "whpk_ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=";
const now = 1796570415;
const body = '{"jsonrpc":"2.0","id":"call_8f2k1","method":"create_invoice"}';

interface Fixture {
  readonly secretKey?: string;
  readonly publicKeys: string[];
  readonly endpoint: string;
  readonly now: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

function fixtures(folder: "valid" | "invalid"): [string, Fixture][] {
  const dir = new URL(`../fixtures/signatures/${folder}/`, import.meta.url);
  return readdirSync(dir)
    .sort()
    .map((name) => [
      `signatures/${folder}/${name}`,
      JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Fixture,
    ]);
}

function standardWebhooksVerify(c: Fixture): boolean {
  vi.useFakeTimers({ toFake: ["Date"], now: c.now * 1000 });
  try {
    new WebhookAsymmetric(c.endpoint, c.publicKeys).verify(c.body, c.headers);
    return true;
  } catch {
    return false;
  }
}

function headerOf(c: Fixture, name: string): string {
  const found = Object.entries(c.headers).find(
    ([key]) => key.toLowerCase() === name,
  );
  return found?.[1] ?? "";
}

describe("the official standardwebhooks library", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(fixtures("valid"))("verifies %s", (_, c) => {
    expect(standardWebhooksVerify(c)).toBe(true);
  });

  it.each(fixtures("invalid"))("refuses %s", (_, c) => {
    expect(standardWebhooksVerify(c)).toBe(false);
  });

  it.each(fixtures("valid"))("signs %s as callsig does", async (_, c) => {
    const id = headerOf(c, Header.Id);
    const timestamp = Number(headerOf(c, Header.Timestamp));
    const theirs = new WebhookAsymmetricSigner(c.secretKey ?? "").sign(
      c.endpoint,
      id,
      new Date(timestamp * 1000),
      c.body,
    );
    const ours = await sign({
      secretKey: c.secretKey ?? "",
      endpoint: c.endpoint,
      id,
      timestamp,
      body: c.body,
    });

    expect(ours[Header.Signature]).toBe(theirs);
  });

  it("verifies what callsig signs", async () => {
    const headers = await sign({
      secretKey,
      endpoint: "invoicer",
      id: "call_1",
      timestamp: now,
      body,
    });

    expect(
      standardWebhooksVerify({
        publicKeys: [publicKey],
        endpoint: "invoicer",
        now,
        headers,
        body,
      }),
    ).toBe(true);
  });
});

describe("sign", () => {
  it("writes whole seconds and the call id", async () => {
    const headers = await sign({
      secretKey,
      endpoint: "invoicer",
      id: "call_1",
      timestamp: now + 0.999,
      body,
    });

    expect(headers[Header.Id]).toBe("call_1");
    expect(headers[Header.Timestamp]).toBe(String(now));
    expect(headers[Header.Signature]).toMatch(/^v2a,[A-Za-z0-9+/]{86}==$/);
  });

  it.each([
    ["no endpoint", { endpoint: "" }],
    ["a dot in the endpoint", { endpoint: "acme.invoicer" }],
    ["no id", { id: "" }],
    ["a negative timestamp", { timestamp: -1 }],
    ["a timestamp that isn't a number", { timestamp: Number.NaN }],
  ])("throws InvalidMessageError for %s", async (_, change) => {
    const input = {
      secretKey,
      endpoint: "invoicer",
      id: "call_1",
      timestamp: now,
      body,
      ...change,
    };

    await expect(sign(input)).rejects.toThrow(InvalidMessageError);
  });

  it.each([
    ["no prefix", "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="],
    ["the public prefix", publicKey],
    ["not base64", "whsk_not base64!"],
    ["unpadded", "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA"],
    ["31 bytes", "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0e"],
  ])("throws InvalidKeyError for a secret key with %s", async (_, key) => {
    await expect(
      sign({
        secretKey: key,
        endpoint: "invoicer",
        id: "call_1",
        timestamp: now,
        body,
      }),
    ).rejects.toThrow(InvalidKeyError);
  });
});

describe("verify", () => {
  async function signed(): Promise<Record<string, string>> {
    return {
      ...(await sign({
        secretKey,
        endpoint: "invoicer",
        id: "call_1",
        timestamp: now,
        body,
      })),
    };
  }

  it("reads a Fetch Headers and a Uint8Array body", async () => {
    const result = await verify({
      publicKeys: [publicKey],
      endpoint: "invoicer",
      headers: new Headers(await signed()),
      body: new TextEncoder().encode(body),
      now,
    });

    expect(result).toEqual({ ok: true });
  });

  it("defaults to the current time", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: (now + 10) * 1000 });
    try {
      const result = await verify({
        publicKeys: [publicKey],
        endpoint: "invoicer",
        headers: await signed(),
        body,
      });
      expect(result).toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  // Some libraries parse these leniently, so they aren't shared fixtures.
  it.each([
    "01796570415",
    "+1796570415",
    "-1",
    "1796570415.0",
    " 1796570415",
    "1796570415s",
    "99999999999999999999",
  ])("refuses the timestamp %j", async (timestamp) => {
    const headers = { ...(await signed()), [Header.Timestamp]: timestamp };
    const result = await verify({
      publicKeys: [publicKey],
      endpoint: "invoicer",
      headers,
      body,
      now,
    });

    expect(result).toMatchObject({
      ok: false,
      code: VerifyCode.InvalidTimestamp,
    });
  });

  it("refuses every call when it has no keys", async () => {
    const result = await verify({
      publicKeys: [],
      endpoint: "invoicer",
      headers: await signed(),
      body,
      now,
    });

    expect(result).toMatchObject({
      ok: false,
      code: VerifyCode.NoMatchingSignature,
    });
  });

  it("throws InvalidKeyError for a key it can't read", async () => {
    await expect(
      verify({
        publicKeys: [secretKey],
        endpoint: "invoicer",
        headers: await signed(),
        body,
        now,
      }),
    ).rejects.toThrow(InvalidKeyError);
  });

  it("throws InvalidMessageError for an endpoint with a dot", async () => {
    await expect(
      verify({
        publicKeys: [publicKey],
        endpoint: "acme.invoicer",
        headers: await signed(),
        body,
        now,
      }),
    ).rejects.toThrow(InvalidMessageError);
  });
});
