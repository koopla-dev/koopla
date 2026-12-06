import { describe, expect, it } from "vitest";
import { ExitCode, run, type Io } from "../src/cli.js";

function capture(): Io & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
}

describe("koopla", () => {
  it.each(["--version", "-v"])("prints the version for %s", (flag) => {
    const io = capture();

    expect(run([flag], "1.2.3", io)).toBe(ExitCode.Ok);
    expect(io.out).toEqual(["1.2.3\n"]);
    expect(io.err).toEqual([]);
  });

  it.each([[[]], [["--nope"]], [["--version", "extra"]]])(
    "prints usage to stderr for %j",
    (args) => {
      const io = capture();

      expect(run(args, "1.2.3", io)).toBe(ExitCode.Usage);
      expect(io.out).toEqual([]);
      expect(io.err).toEqual(["Usage: koopla --version\n"]);
    },
  );
});
