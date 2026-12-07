// @koopla/cli/reference is the data the docs site builds the CLI reference
// and the error pages from (ADR-0028 §6). It must say what koopla --help says,
// so each command's entry is compared with its own --help.
import { describe, expect, it } from "vitest";
import { commands } from "../src/commands/index.js";
import {
  docsUrl,
  errorCodes,
  warningCodes,
  type ErrorCode,
  type WarningCode,
} from "../src/kit/index.js";
import { globalFlags, groups, nameOf } from "../src/router/index.js";
import { reference } from "../src/reference.js";
import { capture } from "./support/modes.js";

const data = reference();

interface HelpJson {
  readonly command: string;
  readonly summary: string;
  readonly usage: string;
  readonly args: readonly unknown[];
  readonly flags: readonly {
    readonly flag: string;
    readonly type: string;
    readonly help: string;
  }[];
  readonly docs: string;
}

async function help(argv: readonly string[]): Promise<{
  readonly json: unknown;
  readonly text: string;
}> {
  const json = await capture([...argv, "--help"], "json", { commands });
  const text = await capture([...argv, "--help"], "no-color", {
    commands,
    columns: 200,
  });
  return {
    json: JSON.parse(json.host.text("stdout")),
    text: text.host.text("stdout"),
  };
}

describe("@koopla/cli/reference", () => {
  it("is plain JSON data", () => {
    expect(JSON.parse(JSON.stringify(data))).toEqual(data);
  });

  it("lists the commands in koopla --help's order and groups", async () => {
    const { json } = await help([]);
    expect(json).toMatchObject({
      commands: data.commands.map((command) => ({
        command: command.name,
        group: command.group,
        summary: command.summary,
      })),
    });
    expect(data.commands.map((command) => command.name)).toEqual(
      commands.map(nameOf),
    );
    expect(data.groups.map((group) => group.group)).toEqual([...groups]);
  });

  it.each(data.commands.map((command) => [command.name, command] as const))(
    "%s says what its --help says",
    async (_, command) => {
      const { json, text } = await help(command.path);
      const said = json as HelpJson;
      expect(command.usage).toBe(said.usage);
      expect(command.summary).toBe(said.summary);
      expect(command.docsUrl).toBe(said.docs);
      expect(said.docs).toBe(`https://koopla.dev/docs/cli/${command.slug}`);
      expect(
        command.args.map(({ name, help, required, repeats }) => ({
          name,
          help,
          required,
          ...(repeats ? { repeats } : {}),
        })),
      ).toEqual(said.args);
      expect(
        command.flags.map(({ name, type, help }) => ({
          flag: name,
          type,
          help,
        })),
      ).toEqual(said.flags);

      expect(text).toContain(`koopla ${command.name}, ${command.summary}`);
      expect(text).toContain(command.usage);
      for (const flag of [...command.flags, ...data.globalFlags]) {
        expect(text).toMatch(rowOf(flag.label, flag.help));
      }
      const group = data.groups.find((g) => g.group === command.group);
      expect(command.groupTitle).toBe(group?.title);
    },
  );

  it("gives a command with formats --format, as its help does", () => {
    const test = data.commands.find((command) => command.name === "test");
    expect(test?.formats).toEqual(["text", "github"]);
    expect(test?.flags.find((flag) => flag.name === "--format")).toMatchObject({
      type: "string",
      value: "<text|github>",
      label: "--format <text|github>",
    });
    const init = data.commands.find((command) => command.name === "init");
    expect(init?.formats).toEqual(["text"]);
  });

  it("lists the global flags with their short names", () => {
    expect(data.globalFlags.map((flag) => flag.name)).toEqual(
      Object.keys(globalFlags).map((flag) => `--${flag}`),
    );
    expect(data.globalFlags.find((flag) => flag.name === "--yes")).toEqual({
      name: "--yes",
      short: "-y",
      type: "boolean",
      help: "Answer yes, or the default, to every question",
      multiple: false,
      label: "-y, --yes",
    });
  });

  it("lists every error and warning code once, with its docs page", () => {
    const all = [...Object.keys(errorCodes), ...Object.keys(warningCodes)];
    expect(data.codes.map((entry) => entry.code)).toEqual(all);
    for (const entry of data.codes) {
      const code = entry.code;
      expect(entry.docsUrl).toBe(docsUrl(code));
      expect(entry.docsUrl).toBe(
        `https://koopla.dev/docs/errors/${entry.slug}`,
      );
      expect(entry.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
      if (entry.kind === "error") {
        const row = errorCodes[code as ErrorCode];
        expect(entry).toMatchObject({ summary: row.summary, exit: row.exit });
      } else {
        expect(entry.summary).toBe(warningCodes[code as WarningCode].summary);
        expect(entry).not.toHaveProperty("exit");
      }
    }
  });
});

/** A help row: the label, a gap, then the help, as Options prints it. */
function rowOf(label: string, help: string): RegExp {
  const escape = (s: string): string =>
    s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`^ +${escape(label)} {2,}${escape(help)}$`, "mu");
}
