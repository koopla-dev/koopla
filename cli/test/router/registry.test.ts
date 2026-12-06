// Every registered command follows ADR-0006 §9: no global flag names, and
// pretty, no-color and json snapshots under test/__snapshots__/commands/.
import { existsSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commands } from "../../src/commands/index.js";
import { globalFlags, nameOf, rootFlags } from "../../src/router/index.js";
import { commandModes } from "../support/modes.js";

const dir = new URL("../__snapshots__/commands/", import.meta.url);
const files = existsSync(dir) ? readdirSync(dir) : [];
const reserved = [...Object.keys(globalFlags), ...Object.keys(rootFlags)];

describe("the command registry", () => {
  it("has no duplicate command paths", () => {
    const names = commands.map(nameOf);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(commands.map((command) => [nameOf(command), command] as const))(
    "%s defines no global flag",
    (_, command) => {
      expect(
        Object.keys(command.flags).filter((flag) => reserved.includes(flag)),
      ).toEqual([]);
      const shorts = Object.values(command.flags).map((spec) => spec.short);
      expect(shorts).not.toContain("y");
      expect(shorts).not.toContain("h");
      expect(shorts).not.toContain("v");
    },
  );

  it.each(commands.map((command) => [nameOf(command)] as const))(
    "%s has pretty, no-color and json snapshots",
    (name) => {
      const prefix = name.replaceAll(" ", "-");
      for (const mode of commandModes) {
        expect(
          files.some(
            (file) =>
              file.startsWith(`${prefix}.`) && file.endsWith(`.${mode}.txt`),
          ),
        ).toBe(true);
      }
    },
  );
});
