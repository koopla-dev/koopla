// The folder holds together: koopla.json is a valid manifest that exposes
// what koopla-shortcuts.json lists, and the rule calls one of its actions.
// `koopla-shortcuts generate --check` needs a Mac with the shortcut, so it is
// the walk-through's job (adapters/shortcuts/README.md), not CI's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkManifest } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";

const folder = join(import.meta.dirname, "..");
const json = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(folder, file), "utf8")) as Record<
    string,
    unknown
  >;

describe("mac-bridge", () => {
  const config = json("koopla-shortcuts.json");
  const manifest = json("koopla.json");

  it("has a koopla.json that passes the spec's checker", () => {
    expect(checkManifest(manifest).ok).toBe(true);
  });

  it("is a websocket app named as the config says, with the actions it lists", () => {
    expect(manifest["transport"]).toEqual({ kind: "websocket" });
    expect(manifest["app"]).toBe(config["app"]);
    expect(Object.keys(manifest["actions"] as object).sort()).toEqual(
      Object.keys(config["actions"] as object).sort(),
    );
  });

  it("holds no decision: consent lives in the Koopla home, never in git", () => {
    expect(JSON.stringify(manifest)).not.toMatch(/consent|allow/);
  });

  it("has a rule that calls one of its actions", () => {
    const rule = readFileSync(join(folder, "rules/echo-on-order.yaml"), "utf8");
    expect(rule).toMatch(/^call: mac\.echo$/m);
  });
});
