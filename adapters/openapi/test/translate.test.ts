import { checkManifest } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { translate } from "../src/translate.js";
import { cases } from "./support.js";

describe("translate: the cases in test/cases/", () => {
  for (const c of cases()) {
    it(c.name, () => {
      const result = translate(c.document, c.config as Config, "0.1.0");
      if (c.manifest !== undefined) {
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.manifest).toEqual(c.manifest);
        // Every expected koopla.json is a valid manifest.
        expect(checkManifest(c.manifest).ok).toBe(true);
      } else {
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(
          result.errors.map((e) => ({
            ...(e.action === undefined ? {} : { action: e.action }),
            code: e.code,
          })),
        ).toEqual(c.errors);
      }
    });
  }

  it("has a case for every row of ADR-0037 §5's tables", () => {
    const codes = new Set(
      cases().flatMap((c) => (c.errors ?? []).map((e) => e.code)),
    );
    expect([...codes].sort()).toEqual(
      [
        "actions_missing",
        "content_unsupported",
        "dialect_unsupported",
        "name_collision",
        "operation_not_found",
        "openapi_unsupported",
        "parameter_unsupported",
        "pattern_not_portable",
        "ref_unsupported",
        "response_unsupported",
        "schema_name_invalid",
        "server_missing",
      ].sort(),
    );
  });
});

function translated(
  name: string,
  version = "0.1.0",
): ReturnType<typeof translate> {
  const c = cases().find((x) => x.name === name);
  if (c === undefined) throw new Error(`no case ${name}`);
  return translate(c.document, c.config as Config, version);
}

describe("translate: what comes with the manifest", () => {
  it("gives a route for each action", () => {
    const result = translated("path-query-array");
    expect(result.ok && result.routes.get("get_item")).toEqual({
      operation: "GET /items/{id}",
      method: "GET",
      path: "/items/{id}",
      parameters: [
        { name: "id", in: "path", array: false },
        { name: "expand", in: "query", array: true },
        { name: "limit", in: "query", array: false },
      ],
      body: false,
      idempotent: true,
      timeoutMs: undefined,
    });
  });

  it("routes a body, and idempotent: false for a POST unless the config says so", () => {
    const post = translated("body-required");
    expect(post.ok && post.routes.get("create_invoice")).toMatchObject({
      method: "POST",
      body: true,
      idempotent: false,
    });
    const job = translated("body-optional");
    expect(job.ok && job.routes.get("start_job")).toMatchObject({
      idempotent: true,
      timeoutMs: 30000,
    });
  });

  it("reports a pattern it left out, and where it was", () => {
    const result = translated("dropped-pattern");
    expect(result.ok && result.dropped).toEqual([
      {
        at: "/actions/x/input/properties/body/properties/email/pattern",
        pattern: "^(?!x)[a-z]+@",
        message: expect.stringContaining("lookahead") as string,
        action: "x",
      },
    ]);
  });

  it("gives the server: the config's, or the document's", () => {
    const fromConfig = translated("server-from-config");
    expect(fromConfig.ok && fromConfig.server).toBe("${DEMO_URL}");
    const fromDocument = translated("body-required");
    expect(fromDocument.ok && fromDocument.server).toBe(
      "https://api.example.com/v1",
    );
  });

  it("resolves a relative server against the document's URL", () => {
    const c = cases().find((x) => x.name === "err-server-missing");
    const url = new URL("https://petstore.example.com/api/v3/openapi.json");
    const result = translate(c?.document, c?.config as Config, "0.1.0", url);
    expect(result.ok && result.server).toBe(
      "https://petstore.example.com/api/v3",
    );
  });

  it("uses the document's origin when a document at a URL names no server", () => {
    const document = {
      openapi: "3.0.3",
      info: { title: "t", version: "1" },
      paths: {
        "/x": {
          get: { operationId: "x", responses: { 200: { description: "ok" } } },
        },
      },
    };
    const config = {
      app: "demo",
      openapi: "u",
      actions: { x: { operation: "x" } },
    };
    const url = new URL("https://api.example.com/docs/openapi.json");
    const result = translate(document, config, "0.1.0", url);
    expect(result.ok && result.server).toBe("https://api.example.com");
  });

  it("keeps the version it is given, and is the same for the same input", () => {
    const a = translated("petstore3", "2.4.0");
    const b = translated("petstore3", "2.4.0");
    expect(a.ok && a.manifest["version"]).toBe("2.4.0");
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("lists the document's operations with a name for each, when the config lists none", () => {
    const result = translated("err-actions-missing");
    expect(!result.ok && result.errors[0]?.message).toContain(
      "http_create_invoice             POST /invoices",
    );
  });

  it("names every error at once", () => {
    const result = translated("err-parameter-unsupported");
    expect(!result.ok && result.errors).toHaveLength(5);
  });
});
