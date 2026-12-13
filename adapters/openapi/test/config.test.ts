import { describe, expect, it } from "vitest";
import { expand, parseConfig, templateNames } from "../src/config.js";
import { AdapterError } from "../src/errors.js";

const minimal = {
  app: "billing",
  openapi: "openapi.json",
  actions: { create_invoice: { operation: "POST /invoices" } },
};

function failure(text: string): AdapterError {
  try {
    parseConfig(text);
  } catch (error) {
    return error as AdapterError;
  }
  throw new Error("parseConfig did not throw");
}

describe("parseConfig", () => {
  it("reads a config", () => {
    const config = {
      ...minimal,
      group: "Finance",
      server: "${BILLING_URL}",
      headers: { Authorization: "Bearer ${BILLING_TOKEN}" },
      actions: {
        create_invoice: { operation: "POST /invoices", idempotent: true },
        get_invoice: {
          operation: "getInvoice",
          timeoutMs: 5000,
          description: "One",
        },
      },
    };
    expect(parseConfig(JSON.stringify(config))).toEqual(config);
  });

  it("takes a config with no actions, which generate answers with the operations", () => {
    expect(
      parseConfig(JSON.stringify({ ...minimal, actions: {} })).actions,
    ).toEqual({});
  });

  it.each([
    ["not JSON", "{", "is not JSON"],
    [
      "an unknown field",
      JSON.stringify({ ...minimal, servers: [] }),
      '"servers" is not a setting',
    ],
    [
      "a missing app",
      JSON.stringify({ openapi: "x", actions: {} }),
      "must have required property 'app'",
    ],
    ["a bad app id", JSON.stringify({ ...minimal, app: "Billing" }), "/app"],
    [
      "a bad action name",
      JSON.stringify({
        ...minimal,
        actions: { "Create-Invoice": { operation: "x" } },
      }),
      "/actions",
    ],
    [
      "an action with no operation",
      JSON.stringify({ ...minimal, actions: { a: {} } }),
      "operation",
    ],
    [
      "a timeout over 5 minutes",
      JSON.stringify({
        ...minimal,
        actions: { a: { operation: "x", timeoutMs: 300001 } },
      }),
      "/timeoutMs",
    ],
    [
      "an unknown action field",
      JSON.stringify({
        ...minimal,
        actions: { a: { operation: "x", retry: 3 } },
      }),
      '"retry" is not a setting',
    ],
    [
      "a header that isn't text",
      JSON.stringify({ ...minimal, headers: { A: 1 } }),
      "/headers/A",
    ],
  ])("refuses %s with config_invalid", (_, text, mentions) => {
    const error = failure(text);
    expect(error).toBeInstanceOf(AdapterError);
    expect(error.code).toBe("config_invalid");
    expect(error.message).toContain(mentions);
  });
});

describe("${NAME}", () => {
  it("lists the names a text reads", () => {
    expect(templateNames("Bearer ${A} ${B_2} $C ${1} ${A}")).toEqual([
      "A",
      "B_2",
      "A",
    ]);
  });

  it("fills them in from the environment", () => {
    expect(
      expand("https://${HOST}/v${V}", { HOST: "api.example.com", V: "2" }, "x"),
    ).toBe("https://api.example.com/v2");
  });

  it("leaves a text with none as it is", () => {
    expect(expand("plain $text {here}", {}, "x")).toBe("plain $text {here}");
  });

  it.each([undefined, ""])(
    "fails with env_missing for a variable set to %j, naming it and where it is read",
    (value) => {
      try {
        expand("Bearer ${TOKEN}", { TOKEN: value }, "the header Authorization");
        expect.unreachable();
      } catch (error) {
        expect(error).toMatchObject({ code: "env_missing" });
        expect((error as Error).message).toContain("TOKEN");
        expect((error as Error).message).toContain("the header Authorization");
      }
    },
  );
});
