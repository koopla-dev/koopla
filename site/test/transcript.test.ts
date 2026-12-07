import { describe, expect, it } from "vitest";
import { SESSION, TEST_PASS } from "../src/snippets/session.ts";
import {
  parseSpans,
  parseTranscript,
  plainText,
  TranscriptError,
} from "../src/snippets/transcript.ts";

describe("parseTranscript", () => {
  it("reads commands, coloured spans and blank lines as gaps", () => {
    expect(
      parseTranscript([
        "$ npx koopla init",
        "{green ✓} wrote {bold a}",
        "",
        "x",
      ]),
    ).toEqual([
      { kind: "command", text: "npx koopla init", gap: false },
      {
        kind: "output",
        gap: false,
        spans: [
          { text: "✓", role: "green" },
          { text: " wrote ", role: "fg" },
          { text: "a", role: "bold" },
        ],
      },
      { kind: "output", gap: true, spans: [{ text: "x", role: "fg" }] },
    ]);
  });

  it("never starts with a gap", () => {
    expect(parseTranscript(["", "$ ls"])[0]).toMatchObject({ gap: false });
  });

  it("refuses an unknown role and unbalanced braces", () => {
    expect(() => parseSpans("{pink ✓} x")).toThrow(TranscriptError);
    expect(() => parseSpans("{green ✓ x")).toThrow(TranscriptError);
  });
});

describe("the session (spec §7.1)", () => {
  const text = SESSION.map(plainText);

  it("fits the terminal's 60 columns", () => {
    for (const line of [...text, ...TEST_PASS.map(plainText)]) {
      // Every glyph in the CLI's output is one UTF-16 unit and one column.
      expect(line.length, line).toBeLessThanOrEqual(60);
    }
  });

  it("tells the story: a manifest, a pairing, a live rule, a breaking change, exit 1", () => {
    expect(text).toContain("$ npx koopla init");
    expect(text).toContain("  ✓ invoicer is paired with hub.local");
    expect(text).toContain("  ✓ invoice-on-order    live");
    expect(text).toContain(
      "  ✕ create_invoice    input.currency  removed    breaking",
    );
    expect(text.at(-1)).toBe("exit code 1 · koopla.dev/docs/contracts");
  });

  it("colours every ✓ green and every ✕ red (OUTPUT.md §1)", () => {
    for (const line of [...SESSION, ...TEST_PASS]) {
      if (line.kind !== "output") continue;
      for (const span of line.spans) {
        if (span.text.trim() === "✓") expect(span.role).toBe("green");
        if (span.text.trim() === "✕") expect(span.role).toBe("red");
      }
    }
  });
});
