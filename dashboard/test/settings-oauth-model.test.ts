// The OAuth sign-in's pure parts (credential spec §8): where the browser
// goes after it, the authorization server's host, the line's buttons, and
// what each failure keeps.
import type { ServerCredential } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import { lineActions } from "../src/pages/settings/CredentialLine.js";
import { timeOrDate } from "../src/pages/settings/format.js";
import {
  callbackElsewhere,
  issuerHost,
  offersBearer,
  storedEnding,
} from "../src/pages/settings/oauth.js";

const CALLBACK = "/api/v1/oauth/callback";

describe("callbackElsewhere (spec §8.3's address note)", () => {
  it.each([
    [
      "the same origin",
      `https://hub.acme.internal${CALLBACK}`,
      "https://hub.acme.internal",
    ],
    [
      "localhost against 127.0.0.1",
      `http://127.0.0.1:7400${CALLBACK}`,
      "http://localhost:7400",
    ],
    [
      "[::1] against localhost",
      `http://[::1]:7400${CALLBACK}`,
      "http://localhost:7400",
    ],
    [
      "a default port written out",
      `https://hub.acme.internal:443${CALLBACK}`,
      "https://hub.acme.internal",
    ],
  ])("is undefined for %s", (_, redirect, dashboard) => {
    expect(callbackElsewhere(redirect, dashboard)).toBeUndefined();
  });

  it("names a loopback redirect from a dashboard elsewhere", () => {
    expect(
      callbackElsewhere(
        `http://127.0.0.1:7400${CALLBACK}`,
        "https://hub.acme.internal",
      ),
    ).toEqual({
      goes: "127.0.0.1:7400",
      here: "hub.acme.internal",
      loopback: true,
    });
  });

  it("names another address", () => {
    expect(
      callbackElsewhere(
        `https://hub-old.acme.internal${CALLBACK}`,
        "https://hub.acme.internal",
      ),
    ).toEqual({
      goes: "hub-old.acme.internal",
      here: "hub.acme.internal",
      loopback: false,
    });
  });

  it("counts loopback on another port as elsewhere", () => {
    expect(
      callbackElsewhere(
        `http://127.0.0.1:7401${CALLBACK}`,
        "http://localhost:7400",
      )?.loopback,
    ).toBe(true);
  });

  it("is undefined for a redirect it can't read", () => {
    expect(callbackElsewhere("not a url", "https://hub.acme.internal")).toBe(
      undefined,
    );
  });
});

describe("issuerHost", () => {
  it.each([
    ["https://auth.acme.internal", "auth.acme.internal"],
    ["https://login.example.com/tenant/v2.0", "login.example.com"],
    ["http://127.0.0.1:4101", "http://127.0.0.1:4101"],
  ])("%s is %s", (issuer, host) => {
    expect(issuerHost(issuer)).toBe(host);
  });
});

const grant = (state: ServerCredential["state"]): ServerCredential => ({
  kind: "oauth",
  origin: "https://mailer.acme.internal",
  setAt: "2026-12-12T10:00:00.000Z",
  state,
  issuer: "https://auth.acme.internal",
  expiresAt: null,
  refreshFailure: null,
});
const bearer: ServerCredential = {
  kind: "bearer",
  origin: "https://mailer.acme.internal",
  setAt: "2026-12-12T10:00:00.000Z",
  state: "ok",
};

describe("lineActions (spec §8.2)", () => {
  it.each([
    ["none", null, "oauth Sign in with OAuth, bearer Set bearer token"],
    [
      "a bearer token",
      bearer,
      "oauth Sign in with OAuth, bearer Replace bearer token",
    ],
    ["OAuth", grant("ok"), "oauth Sign in again, bearer Use a bearer token"],
    [
      "OAuth unreadable",
      grant("unreadable"),
      "oauth Sign in again, bearer Use a bearer token",
    ],
    [
      "OAuth that needs a sign-in",
      grant("needs_consent"),
      "oauth Sign in again",
    ],
  ])("%s", (_, credential, actions) => {
    expect(
      lineActions(credential)
        .map((a) => `${a.panel} ${a.label}`)
        .join(", "),
    ).toBe(actions);
  });
});

describe("what a failure keeps (spec §8.3)", () => {
  it("ends with what is stored", () => {
    expect(storedEnding(null)).toBe("Nothing was stored.");
    expect(storedEnding(bearer)).toBe("The current bearer token stays.");
    expect(storedEnding(grant("needs_consent"))).toBe(
      "The current sign-in stays.",
    );
  });

  it("offers a bearer token in every state but needs_consent", () => {
    expect(offersBearer(null)).toBe(true);
    expect(offersBearer(bearer)).toBe(true);
    expect(offersBearer(grant("ok"))).toBe(true);
    expect(offersBearer(grant("needs_consent"))).toBe(false);
  });
});

describe("timeOrDate (spec §8.1)", () => {
  it("writes today's time on a 24-hour clock, else the date", () => {
    const now = new Date(2026, 11, 12, 18, 0).getTime();
    expect(timeOrDate(new Date(2026, 11, 12, 14, 2).toISOString(), now)).toBe(
      "14:02",
    );
    expect(timeOrDate(new Date(2026, 11, 11, 23, 59).toISOString(), now)).toBe(
      "Dec 11",
    );
    expect(timeOrDate(new Date(2025, 11, 12, 14, 2).toISOString(), now)).toBe(
      "Dec 12, 2025",
    );
  });
});
