import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { BridgeError } from "../src/errors.js";

const minimal = {
  app: "mac",
  actions: { add_todo: { shortcut: "Add to Things" } },
};

function failure(text: string): BridgeError {
  try {
    parseConfig(text);
  } catch (error) {
    return error as BridgeError;
  }
  throw new Error("parseConfig did not throw");
}

describe("parseConfig", () => {
  it("reads a config", () => {
    const config = {
      app: "mac",
      group: "Desktop",
      actions: {
        add_todo: {
          shortcut: "Add to Things",
          description: "Adds a to-do to the Things inbox",
          input: { type: "object", required: ["title"] },
          output: { type: "string" },
          idempotent: false,
          timeoutMs: 5000,
        },
      },
    };
    expect(parseConfig(JSON.stringify(config))).toEqual(config);
  });

  it("takes a config with no actions, which generate answers with the shortcuts", () => {
    expect(parseConfig(JSON.stringify({ app: "mac", actions: {} }))).toEqual({
      app: "mac",
      actions: {},
    });
  });

  it.each([
    ["not JSON", "{", "is not JSON"],
    [
      "an unknown field",
      JSON.stringify({ ...minimal, openapi: "x" }),
      '"openapi" is not a setting',
    ],
    [
      "an unknown field of an action",
      JSON.stringify({
        ...minimal,
        actions: { add_todo: { shortcut: "x", script: "do shell script" } },
      }),
      '"script" is not a setting',
    ],
    [
      "a missing app",
      JSON.stringify({ actions: {} }),
      "must have required property 'app'",
    ],
    ["a bad app id", JSON.stringify({ ...minimal, app: "Mac" }), "/app"],
    [
      "a bad action name",
      JSON.stringify({
        ...minimal,
        actions: { "Add Todo": { shortcut: "x" } },
      }),
      "/actions",
    ],
    [
      "an action with no shortcut",
      JSON.stringify({ ...minimal, actions: { add_todo: {} } }),
      "must have required property 'shortcut'",
    ],
    [
      "an empty shortcut name",
      JSON.stringify({ ...minimal, actions: { add_todo: { shortcut: "" } } }),
      "/actions/add_todo/shortcut",
    ],
    [
      "a timeout of zero",
      JSON.stringify({
        ...minimal,
        actions: { add_todo: { shortcut: "x", timeoutMs: 0 } },
      }),
      "/actions/add_todo/timeoutMs",
    ],
  ])("refuses %s as config_invalid", (_name, text, message) => {
    const error = failure(text);
    expect(error).toBeInstanceOf(BridgeError);
    expect(error.code).toBe("config_invalid");
    expect(error.message).toContain(message);
  });

  it("lists every problem at once", () => {
    const error = failure(
      JSON.stringify({ app: "Mac", extra: 1, actions: {} }),
    );
    expect(error.message).toContain("/app");
    expect(error.message).toContain('"extra" is not a setting');
  });
});
