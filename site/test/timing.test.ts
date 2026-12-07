import { describe, expect, it } from "vitest";
import { SESSION } from "../src/snippets/session.ts";
import { timeline, TIMING } from "../src/snippets/timing.ts";
import { parseTranscript } from "../src/snippets/transcript.ts";

describe("timeline (spec §7.4)", () => {
  it("types a command, then shows its output 0.4 s later and 0.2 s apart", () => {
    const { lines, cursor } = timeline(
      parseTranscript(["$ npx koopla init", "a", "b", "", "$ ls", "c"]),
    );
    const [init, a, b, ls, c] = lines;
    expect(init?.delay).toBe(TIMING.start);
    // 15 characters at 40 a second is 375 ms: the floor of 500 ms applies.
    expect(init?.type).toEqual({ delay: 400, duration: 500 });
    expect(a?.delay).toBe(900 + 400);
    expect(b?.delay).toBe(1300 + 200);
    expect(ls?.delay).toBe(1500 + 500);
    expect(c?.delay).toBe(2000 + 100 + 500 + 400);
    expect(cursor).toBe(3000 + 400);
  });

  it("types at 40 characters a second", () => {
    const [line] = timeline(parseTranscript(["$ " + "x".repeat(40)])).lines;
    expect(line?.type?.duration).toBe(1000);
  });

  it("waits 0.8 s for koopla test's first line", () => {
    const [test, first] = timeline(
      parseTranscript(["$ npx koopla test", "x"]),
    ).lines;
    const end = (test?.type?.delay ?? 0) + (test?.type?.duration ?? 0);
    expect(first?.delay).toBe(end + 800);
  });

  it("starts the next command 0.5 s after one with no output", () => {
    const [commit, next] = timeline(
      parseTranscript(["$ git commit", "$ ls"]),
    ).lines;
    const end = (commit?.type?.delay ?? 0) + (commit?.type?.duration ?? 0);
    expect(next?.delay).toBe(end + 500);
  });

  it("plays the whole session in about 12 seconds", () => {
    const { cursor } = timeline(SESSION);
    expect(cursor).toBeGreaterThan(10_000);
    expect(cursor).toBeLessThan(16_000);
  });
});
