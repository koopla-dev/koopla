// The adapter's folder holds together: koopla.json is a valid manifest that
// exposes what koopla-openapi.json lists, and the rule calls one of its
// actions. `koopla-openapi generate --check` against the live API is the end
// to end test's job (e2e/test/adapter-openapi.test.ts).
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

describe("billing-adapter", () => {
  const config = json("koopla-openapi.json");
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

  it("holds no secret: the config reads its key from the environment", () => {
    expect(JSON.stringify(config["headers"])).toBe(
      '{"X-Api-Key":"${BILLING_API_KEY}"}',
    );
    expect(JSON.stringify(manifest)).not.toContain("BILLING_API_KEY");
  });

  it("has a rule that calls one of its actions", () => {
    const rule = readFileSync(
      join(folder, "rules/invoice-in-billing.yaml"),
      "utf8",
    );
    expect(rule).toMatch(/^call: billing\.create_invoice$/m);
  });
});
