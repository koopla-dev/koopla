// The fixtures in spec/fixtures test the checker through the conformance
// runner. These tests cover what a fixture can't: thrown errors, and the
// places where TypeScript deliberately differs from Go.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  actionInput,
  actionOutput,
  checkCall,
  checkHubAPI,
  checkManifest,
  eventPayload,
  UnknownDefinitionError,
  UnknownSchemaError,
  type CheckedManifest,
} from "../src/validate.js";

const invoicer: unknown = JSON.parse(
  readFileSync(
    new URL("../fixtures/manifests/valid/invoicer.json", import.meta.url),
    "utf8",
  ),
);

function checked(doc: unknown): CheckedManifest {
  const result = checkManifest(doc);
  if (!result.ok) {
    throw new Error(`invalid manifest: ${JSON.stringify(result.problems)}`);
  }
  return result.manifest;
}

/** A valid manifest whose one action has the given input schema. */
function withInput(input: unknown): unknown {
  return {
    koopla: "0.1",
    app: "forms",
    version: "1.0.0",
    transport: { kind: "websocket" },
    actions: { submit: { input, output: true } },
  };
}

describe("checkManifest", () => {
  it("names schemas by their JSON Pointer", () => {
    expect([
      actionInput("create_invoice"),
      actionOutput("create_invoice"),
      eventPayload("invoice.paid"),
    ]).toEqual([
      "/actions/create_invoice/input",
      "/actions/create_invoice/output",
      "/events/invoice.paid/payload",
    ]);
  });

  it.each([
    actionInput("send_reminder"),
    eventPayload("invoice.voided"),
    "/schemas/Invoice", // a shared schema is not an input, output or payload
  ])("throws UnknownSchemaError for %s", (schema) => {
    const manifest = checked(invoicer);

    expect(() => manifest.check(schema, {})).toThrow(UnknownSchemaError);
  });

  it("reports a propertyNames failure in an app's schema at the member", () => {
    // Go reports it at the same place
    // (TestPropertyNamesInAnAppSchemaAreReportedAtTheMember).
    const manifest = checked(
      withInput({ type: "object", propertyNames: { pattern: "^[a-z]+$" } }),
    );

    expect(manifest.check(actionInput("submit"), { ok: 1, Bad: 2 })).toEqual([
      {
        code: "schema",
        at: "/Bad",
        message: "property name must be valid",
      },
    ]);
  });

  it("reports problems sorted and without duplicates", () => {
    const result = checkManifest({
      koopla: "0.1",
      app: "a",
      version: "1.0.0",
      transport: { kind: "ftp", url: "ftp://a.example" },
      actions: { aB: { input: { type: "object" }, output: true }, cD: true },
    });
    if (result.ok) {
      throw new Error("want problems");
    }
    const keys = result.problems.map((p) =>
      JSON.stringify([p.at, p.code, p.message]),
    );

    expect(new Set(keys).size).toBe(keys.length);
    expect(result.problems.map((p) => p.at)).toEqual(
      result.problems.map((p) => p.at).sort(),
    );
  });
});

describe("checkCall", () => {
  it("accepts a valid call and refuses an invalid one", () => {
    expect(checkCall({ jsonrpc: "2.0", id: "call_1", result: null })).toEqual(
      [],
    );
    expect(
      checkCall({ jsonrpc: "2.0", id: "call_1", result: null, error: {} }),
    ).toContainEqual(expect.objectContaining({ code: "schema", at: "/error" }));
  });
});

describe("checkHubAPI", () => {
  const app = {
    app: "budget",
    group: "Finance",
    firstSeenAt: "2026-12-01T09:12:44.218Z",
    transport: { kind: "http", url: "https://budget.example/koopla" },
    presence: { status: "online", lastSeenAt: "2026-12-06T15:20:15.091Z" },
    current: {
      app: "budget",
      version: "3.0.2",
      digest: `sha256:${"0".repeat(64)}`,
      publishedAt: "2026-12-01T09:12:44.218Z",
      actions: 1,
      events: 0,
    },
  };

  it("accepts a body that matches its definition", () => {
    expect(checkHubAPI("AppList", { apps: [app] })).toEqual([]);
    expect(
      checkHubAPI("StreamMessage", { type: "invalidate", topics: ["traffic"] }),
    ).toEqual([]);
  });

  it("reports where a body breaks its definition", () => {
    expect(checkHubAPI("App", { ...app, group: "" })).toContainEqual(
      expect.objectContaining({ code: "schema", at: "/group" }),
    );
  });

  it("checks the pairing exchange", () => {
    const pairing = {
      secret: `kpl_live_${"0".repeat(64)}`,
      token: {
        id: "tok_5d1c0b7e9a2f4c11",
        kind: "app",
        app: "budget",
        prefix: "kpl_live_0000",
        scopes: ["actions:serve"],
        createdAt: "2026-12-06T15:21:40.502Z",
        lastUsedAt: null,
        serverCredential: null,
      },
      manifest: app.current,
      hub: { name: "hub.local" },
      rules: {
        using: 1,
        paused: [
          {
            rule: "invoice-on-order",
            on: "shop.order.paid",
            call: "budget.add_row",
            findings: [
              {
                code: "action_removed",
                effect: "breaking",
                at: "/actions/add_row",
                path: [],
                reason: "removed",
                rules: [{ rule: "invoice-on-order", fields: [] }],
              },
            ],
          },
        ],
      },
    };
    expect(checkHubAPI("Pairing", pairing)).toEqual([]);
    expect(
      checkHubAPI("PairingRequest", { code: "7q4m2x", manifest: {} }),
    ).toEqual([]);
    expect(
      checkHubAPI("Pairing", { ...pairing, rules: { using: 0 } }),
    ).toContainEqual(expect.objectContaining({ code: "schema", at: "/rules" }));
  });

  it("checks a bearer token for an MCP server", () => {
    expect(checkHubAPI("ServerCredentialRequest", { bearer: "a!b~c" })).toEqual(
      [],
    );
    for (const bearer of ["", "Bearer abc", "a\r\nb", "a".repeat(4097)]) {
      expect(checkHubAPI("ServerCredentialRequest", { bearer })).not.toEqual(
        [],
      );
    }
    expect(
      checkHubAPI("PairingRequest", {
        code: "KPL-7Q4-M2X",
        mcp: { app: "mailer", url: "https://mailer.example/mcp", bearer: "t" },
      }),
    ).toEqual([]);
  });

  it("checks an OAuth sign-in for an MCP server", () => {
    const mcp = { app: "mailer", url: "https://mailer.example/mcp" };
    const consent = {
      id: "cs_4f1c09a2e7b3d815",
      app: "mailer",
      token: null,
      issuer: "https://auth.example",
      authorizationUrl: "https://auth.example/authorize?state=s",
      redirectUri: "http://127.0.0.1:7400/api/v1/oauth/callback",
      expiresAt: "2026-12-12T10:31:40.502Z",
      state: "pending",
      reason: null,
      error: null,
    };
    expect(
      checkHubAPI("PairingRequest", {
        code: "KPL-7Q4-M2X",
        mcp: { ...mcp, oauth: {} },
      }),
    ).toEqual([]);
    expect(
      checkHubAPI("PairingRequest", {
        code: "KPL-7Q4-M2X",
        mcp: { ...mcp, oauth: {}, bearer: "t" },
      }),
    ).not.toEqual([]);
    expect(checkHubAPI("PairingPending", { consent })).toEqual([]);
    expect(
      checkHubAPI("Consent", {
        ...consent,
        state: "failed",
        reason: "refused",
        error: "invalid_scope",
      }),
    ).toEqual([]);
    expect(checkHubAPI("Consent", { ...consent, state: "failed" })).not.toEqual(
      [],
    );
    expect(checkHubAPI("OAuthErrorCode", 'a"b')).not.toEqual([]);
  });

  it("knows a pairing code's canonical form", () => {
    expect(checkHubAPI("PairingCodeText", "KPL-7Q4-M2X")).toEqual([]);
    for (const code of ["kpl-7q4-m2x", "KPL-7Q4", "KPL-OIL-012", "7Q4-M2X"]) {
      expect(checkHubAPI("PairingCodeText", code)).not.toEqual([]);
    }
  });

  it("checks a local hub's hub.json", () => {
    const local = {
      pid: 4242,
      url: "http://127.0.0.1:7400",
      version: "0.2.0",
      startedAt: "2026-12-12T09:14:03.120Z",
    };
    expect(checkHubAPI("LocalHub", local)).toEqual([]);
    expect(
      checkHubAPI("LocalHub", { ...local, url: "https://127.0.0.1:7400" }),
    ).toContainEqual(expect.objectContaining({ code: "schema", at: "/url" }));
    expect(checkHubAPI("LocalHub", { ...local, pid: 0 })).toContainEqual(
      expect.objectContaining({ code: "schema", at: "/pid" }),
    );
  });

  it("throws for a definition that doesn't exist", () => {
    expect(() => checkHubAPI("Nope", {})).toThrow(UnknownDefinitionError);
    expect(() => checkHubAPI("toString", {})).toThrow(UnknownDefinitionError);
  });
});
