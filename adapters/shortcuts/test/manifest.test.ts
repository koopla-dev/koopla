import { checkManifest } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { buildManifest, differences } from "../src/manifest.js";

const config: Config = {
  app: "mac",
  group: "Desktop",
  actions: {
    add_todo: {
      shortcut: "Add to Things",
      description: "Adds a to-do to the Things inbox",
      input: {
        type: "object",
        required: ["title"],
        properties: { title: { type: "string", maxLength: 200 } },
        additionalProperties: false,
      },
      output: { type: "string" },
    },
    ping: { shortcut: "Ping", idempotent: true, timeoutMs: 5000 },
  },
};

function built(c: Config = config, version = "0.1.0") {
  const result = buildManifest(c, version);
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join());
  return result.manifest;
}

describe("buildManifest", () => {
  it("builds a manifest on the websocket transport that the spec's checker accepts", () => {
    const manifest = built();
    expect(checkManifest(manifest).ok).toBe(true);
    expect(manifest).toMatchObject({
      koopla: "0.1",
      app: "mac",
      version: "0.1.0",
      group: "Desktop",
      transport: { kind: "websocket" },
    });
  });

  it("defaults the input to nothing, the output to null and the timeout to 30 seconds", () => {
    const actions = built()["actions"] as Record<string, unknown>;
    expect(actions["ping"]).toEqual({
      input: { additionalProperties: false, type: "object" },
      output: { type: "null" },
      idempotent: true,
      timeoutMs: 5000,
    });
    expect(actions["add_todo"]).toMatchObject({ timeoutMs: 30000 });
  });

  it("leaves idempotent out unless the config says so", () => {
    const actions = built()["actions"] as Record<string, object>;
    expect(actions["add_todo"]).not.toHaveProperty("idempotent");
  });

  it("writes the top members as koopla init does, and each action's in alphabetical order, so a regeneration is stable", () => {
    const text = JSON.stringify(built());
    expect(text.indexOf('"app"')).toBeLessThan(text.indexOf('"version"'));
    expect(text.indexOf('"add_todo"')).toBeLessThan(text.indexOf('"ping"'));
    expect(text.indexOf('"description"')).toBeLessThan(text.indexOf('"input"'));
    expect(text.indexOf('"input"')).toBeLessThan(text.indexOf('"output"'));
  });

  it("reports a schema the spec refuses, naming the action", () => {
    const result = buildManifest(
      {
        app: "mac",
        actions: {
          bad: {
            shortcut: "Bad",
            input: { type: "object", pattern: "(?<=a)b" },
          },
        },
      },
      "0.1.0",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]).toMatchObject({
        code: "manifest_invalid",
        action: "bad",
      });
    }
  });
});

describe("differences", () => {
  it("is empty for the same manifest, whatever the version", () => {
    expect(differences(built(), built(config, "3.1.4"))).toEqual([]);
  });

  it("names each action that differs, then the other members that do", () => {
    const changed = built({
      ...config,
      group: "Mac",
      actions: {
        ...config.actions,
        ping: { shortcut: "Ping", timeoutMs: 1 },
        extra: { shortcut: "Extra" },
      },
    });
    expect(differences(changed, built())).toEqual(["extra", "ping", "group"]);
  });
});
