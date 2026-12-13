import { describe, expect, it } from "vitest";
import { macShortcuts, parseList, shortcutsBinary } from "../src/shortcuts.js";
import { fakeExec } from "./support.js";

describe("parseList", () => {
  it("reads Name (IDENTIFIER) lines, names with parentheses and spaces included", () => {
    expect(
      parseList(
        [
          "Add to Things (6c3e1f2a-0000-4000-8000-000000000001)",
          "Résumé (draft) (6C3E1F2A-0000-4000-8000-000000000002)",
          "",
          "not a shortcut line",
        ].join("\n"),
      ),
    ).toEqual([
      {
        name: "Add to Things",
        identifier: "6C3E1F2A-0000-4000-8000-000000000001",
      },
      {
        name: "Résumé (draft)",
        identifier: "6C3E1F2A-0000-4000-8000-000000000002",
      },
    ]);
  });
});

describe("macShortcuts", () => {
  const id = "6C3E1F2A-0000-4000-8000-000000000001";
  const never = new AbortController().signal;

  it("lists with --show-identifiers", async () => {
    const { exec, calls } = fakeExec({ stdout: `Add to Things (${id})\n` });
    expect(await macShortcuts(exec).list()).toEqual([
      { name: "Add to Things", identifier: id },
    ]);
    expect(calls).toEqual([
      { file: shortcutsBinary, args: ["list", "--show-identifiers"] },
    ]);
    expect(shortcutsBinary).toBe("/usr/bin/shortcuts");
  });

  it("fails to list with the program's own words", async () => {
    const { exec } = fakeExec({
      code: 1,
      stderr: "Shortcuts is not available\n",
    });
    await expect(macShortcuts(exec).list()).rejects.toThrow(
      "shortcuts list failed with exit 1: Shortcuts is not available",
    );
  });

  it("runs the identifier, never a name, with the input and output paths", async () => {
    const { exec, calls } = fakeExec();
    const outcome = await macShortcuts(exec).run(
      {
        identifier: id,
        inputPath: "/s/input.json",
        outputPath: "/s/output",
        outputType: "public.plain-text",
      },
      never,
    );
    expect(outcome).toEqual({ kind: "done" });
    expect(calls).toEqual([
      {
        file: "/usr/bin/shortcuts",
        args: [
          "run",
          id,
          "--input-path",
          "/s/input.json",
          "--output-path",
          "/s/output",
          "--output-type",
          "public.plain-text",
        ],
      },
    ]);
  });

  it("passes no input or output when the action has none", async () => {
    const { exec, calls } = fakeExec();
    await macShortcuts(exec).run({ identifier: id }, never);
    expect(calls[0]?.args).toEqual(["run", id]);
  });

  it("says a non-zero exit failed, and an abort aborted", async () => {
    expect(
      await macShortcuts(fakeExec({ code: 1 }).exec).run(
        { identifier: id },
        never,
      ),
    ).toEqual({ kind: "failed", code: 1 });
    expect(
      await macShortcuts(fakeExec({ code: undefined, aborted: true }).exec).run(
        { identifier: id },
        never,
      ),
    ).toEqual({ kind: "aborted" });
  });
});
