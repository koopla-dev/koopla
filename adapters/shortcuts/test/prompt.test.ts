import { describe, expect, it } from "vitest";
import {
  consentCommand,
  dialogScript,
  osascriptBinary,
  osascriptPrompter,
} from "../src/prompt.js";
import { fakeExec } from "./support.js";

const question = {
  rule: "todo-on-order",
  host: "127.0.0.1:7777",
  shortcut: "Add to Things",
  command: consentCommand,
};

describe("osascriptPrompter", () => {
  it("runs osascript by its absolute path, with the script and the values after --", async () => {
    const { exec, calls } = fakeExec({ stdout: "allow\n" });
    expect(await osascriptPrompter(exec).ask(question)).toBe("allow");
    expect(calls).toEqual([
      {
        file: osascriptBinary,
        args: [
          "-e",
          dialogScript,
          "--",
          "todo-on-order",
          "127.0.0.1:7777",
          "Add to Things",
          "koopla-shortcuts consent",
        ],
      },
    ]);
    expect(osascriptBinary).toBe("/usr/bin/osascript");
  });

  it("uses the same script for every question, and puts an injecting rule id only in argv", async () => {
    const hostile = 'a"; do shell script "touch /tmp/pwn"; "';
    const { exec, calls } = fakeExec({ stdout: "deny\n" });
    const prompter = osascriptPrompter(exec);
    await prompter.ask(question);
    await prompter.ask({ ...question, rule: hostile, shortcut: hostile });

    expect(calls[1]?.args[1]).toBe(calls[0]?.args[1]);
    expect(calls[1]?.args[1]).not.toContain("pwn");
    expect(calls[1]?.args).toContain(hostile);
    expect(dialogScript).toContain("on run argv");
  });

  it("names a recovery command short enough to stay on one dialog line", () => {
    expect(consentCommand).toBe("koopla-shortcuts consent");
    expect(consentCommand.length).toBeLessThanOrEqual(24);
    expect(consentCommand).not.toContain("\u00a0");
  });

  it("has two buttons, with Don't Allow the default and the one Escape presses", () => {
    expect(dialogScript).toContain('buttons {"Don\'t Allow", "Allow"}');
    expect(dialogScript).toContain('default button "Don\'t Allow"');
    expect(dialogScript).toContain('cancel button "Don\'t Allow"');
  });

  it.each([
    ["allow\n", "allow"],
    ["deny\n", "deny"],
    ["timeout\n", "timeout"],
  ])("reads %j as %s", async (stdout, answer) => {
    const { exec } = fakeExec({ stdout });
    expect(await osascriptPrompter(exec).ask(question)).toBe(answer);
  });

  it.each([
    [
      "a failed script, as with no GUI session",
      { code: 1, stderr: "execution error: (-1743)" },
    ],
    ["output it doesn't know", { stdout: "maybe" }],
  ])("is unavailable for %s", async (_name, result) => {
    const { exec } = fakeExec(result);
    expect(await osascriptPrompter(exec).ask(question)).toBe("unavailable");
  });

  it("is unavailable when osascript can't start", async () => {
    const prompter = osascriptPrompter(() =>
      Promise.reject(new Error("ENOENT")),
    );
    expect(await prompter.ask(question)).toBe("unavailable");
  });
});
