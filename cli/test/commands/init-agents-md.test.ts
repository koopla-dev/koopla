// What init does to AGENTS.md: one case per row of ADR-0014 §6.
import { describe, expect, it } from "vitest";
import {
  BEGIN,
  END,
  agentsBlock,
  planAgentsMd,
} from "../../src/commands/init/agents-md.js";

const BLOCK = agentsBlock(["next"]);

describe("AGENTS.md", () => {
  it("doesn't exist: creates it with the block", () => {
    expect(planAgentsMd(undefined, BLOCK)).toEqual({
      kind: "create",
      text: `${BLOCK}\n`,
    });
  });

  it("exists without the markers: appends the block after one blank line", () => {
    expect(planAgentsMd("# Shop\n\nRun the tests.\n\n\n", BLOCK)).toEqual({
      kind: "append",
      text: `# Shop\n\nRun the tests.\n\n${BLOCK}\n`,
    });
  });

  it("has one pair of markers: replaces what is between them", () => {
    const existing = `# Shop\n\n${BEGIN}\nold\n${END}\n\nMore rules.\n`;
    expect(planAgentsMd(existing, BLOCK)).toEqual({
      kind: "replace",
      text: `# Shop\n\n${BLOCK}\n\nMore rules.\n`,
    });
  });

  it("has the same block: unchanged", () => {
    expect(planAgentsMd(`# Shop\n\n${BLOCK}\n`, BLOCK)).toEqual({
      kind: "unchanged",
    });
  });

  it.each([
    ["one begin marker", `${BEGIN}\nold\n`],
    ["one end marker", `old\n${END}\n`],
    ["two pairs", `${BEGIN}\n${END}\n${BEGIN}\n${END}\n`],
    ["end before begin", `${END}\n${BEGIN}\n`],
  ])("has %s: left alone", (_, existing) => {
    expect(planAgentsMd(existing, BLOCK)).toEqual({ kind: "broken" });
  });

  it("is wrapped in the markers and names each framework found", () => {
    expect(BLOCK.startsWith(BEGIN)).toBe(true);
    expect(BLOCK.endsWith(END)).toBe(true);
    expect(agentsBlock(["next", "express"])).not.toBe(BLOCK);
    expect(agentsBlock([])).toContain(
      "Pass `app.fetch` to your server as the handler for POST requests at `transport.url`'s path.",
    );
  });
});
