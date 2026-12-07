import { describe, expect, it } from "vitest";
import { isCommand, shownCommands } from "./support/commands.ts";

describe("shownCommands (BORG-495)", () => {
  it("reads the words a prompt, a runner or inline code runs", () => {
    expect(
      shownCommands(
        [
          "$ npx koopla rules apply rules/ --yes",
          "$ koopla init my-app",
          "  - run: npx --yes koopla test --format github",
          "  - run: npx --yes @koopla/cli test",
          "$ pnpm dlx koopla init",
          'next: ["git diff rules/", "koopla rules apply rules/"]',
        ].join("\n"),
      ),
    ).toEqual([
      ["rules", "apply"],
      ["init", "my-app"],
      ["test"],
      ["test"],
      ["init"],
      ["rules", "apply"],
    ]);
    expect(shownCommands("$ npx koopla validate koopla.json")).toEqual([
      ["validate"],
    ]);
    expect(shownCommands("koopla pair --mcp <url>")).toEqual([["pair"]]);
  });

  it("skips runs with no command, and text that only names koopla", () => {
    expect(
      shownCommands(
        [
          "$ npx koopla --help",
          "$ koopla <command> --help",
          "! left AGENTS.md alone  its koopla markers don't pair up",
          "    Did you mean koopla rules apply?",
          "koopla.json",
          "$ koopla-hub",
          "pnpm add @koopla/cli",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

describe("isCommand", () => {
  const paths = [["init"], ["rules", "apply"]];

  it("accepts words that start with a command's path", () => {
    expect(isCommand(["init", "my-app"], paths)).toBe(true);
    expect(isCommand(["rules", "apply"], paths)).toBe(true);
  });

  it("refuses a command the registry doesn't have", () => {
    expect(isCommand(["validate"], paths)).toBe(false);
    expect(isCommand(["rule", "apply"], paths)).toBe(false);
    expect(isCommand(["rules"], paths)).toBe(false);
  });
});
