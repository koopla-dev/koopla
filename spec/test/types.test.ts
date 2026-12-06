// The TypeScript types are generated from the schemas and committed
// (ADR-0003 §4). These tests fail when the committed files are stale.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateTypes } from "../scripts/types.js";
import type { StreamMessage, Topic } from "../src/types/index.js";

describe("generated types", () => {
  it("match the schemas", async () => {
    const files = await generateTypes();
    expect(files.size).toBeGreaterThan(0);
    for (const [path, want] of files) {
      const got = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
      expect(
        got,
        `${path} is stale: run pnpm --filter @koopla/spec generate`,
      ).toBe(want);
    }
  });

  it("name every stream message by its type", () => {
    const describeMessage = (m: StreamMessage): string => {
      switch (m.type) {
        case "hub":
          return m.hub.name;
        case "invalidate":
          return m.topics.join(",");
        case "activity":
          return m.events.map((e) => `${e.id}@${String(e.changes)}`).join(",");
      }
    };
    const topic: Topic = "apps";
    expect(describeMessage({ type: "invalidate", topics: [topic] })).toBe(
      "apps",
    );
  });
});
