// Output formats (ADR-0021 §7): --format on the commands that declare it,
// the github format's frame and annotations, and their escaping.
import { describe, expect, it } from "vitest";
import { run } from "../../src/cli.js";
import {
  escapeMessage,
  escapeProperty,
  workflowCommand,
} from "../../src/kit/annotations.js";
import { BadArgumentError, t } from "../../src/kit/index.js";
import { defineCommand, done, failed } from "../../src/router/index.js";
import { fakeHost, RANDOM_TOKEN } from "../support/host.js";
import { capture } from "../support/modes.js";

/** A command with the github format: it annotates what its flags say. */
const checked = defineCommand({
  path: ["check"],
  group: "contracts",
  summary: "A check with annotations",
  formats: ["github"],
  flags: {
    outcome: {
      type: "string",
      value: "<done|failed|thrown|reported>",
      help: "How",
    },
  },
  run({ ui, flags }) {
    ui.line("done", ["Checked ", t.subject("::error::x")]);
    ui.annotate({
      level: "warning",
      location: { file: "apps/budget/koopla.json", line: 21, column: 9 },
      title: "add_row input.rowId is a breaking change",
      message: [
        ["string ", t.symbol("flowsTo"), " integer"],
        "No rule uses it.",
      ],
    });
    if (flags.outcome === "reported")
      ui.annotate({
        level: "error",
        location: { file: "koopla.json", line: 4 },
        title: "The argument at line 4",
        message: ["It is thrown."],
        reports: "E-BAD-ARGUMENT",
      });
    if (flags.outcome === "thrown" || flags.outcome === "reported")
      throw new BadArgumentError("--outcome", "is thrown", "check");
    if (flags.outcome === "failed")
      return Promise.resolve(
        failed(
          { checked: 1 },
          {
            code: "E-RULES-INCOMPATIBLE",
            message: ["1 breaking change", t.detail("1 rule would break")],
          },
        ),
      );
    return Promise.resolve(done({ checked: 1 }));
  },
});

const plain = defineCommand({
  path: ["plain"],
  group: "start",
  summary: "A command with text only",
  flags: {},
  run: () => Promise.resolve(done({})),
});

const commands = [checked, plain];

async function stdout(argv: readonly string[]): Promise<{
  exit: number;
  out: string;
  err: string;
}> {
  const host = fakeHost({ env: { LANG: "en_US.UTF-8" } });
  const exit = await run(argv, "0.1.0", host, commands);
  return { exit, out: host.text("stdout"), err: host.text("stderr") };
}

describe("escaping (ADR-0021 §7)", () => {
  it("escapes %, CR and LF in a message", () => {
    expect(escapeMessage("100% done\r\nnext")).toBe("100%25 done%0D%0Anext");
  });

  it("also escapes : and , in a property", () => {
    expect(escapeProperty("a:b,c%\n")).toBe("a%3Ab%2Cc%25%0A");
  });

  it("writes properties, then the message, one item per line", () => {
    expect(
      workflowCommand(
        {
          level: "error",
          location: { file: "koopla.json", line: 3 },
          title: "add_row input.amount breaks 1 rule",
          message: ["number → string", "Rule a maps $.x → add_row.amount."],
        },
        "koopla",
      ),
    ).toBe(
      "::error file=koopla.json,line=3,title=add_row input.amount breaks 1 rule::number → string%0ARule a maps $.x → add_row.amount.",
    );
  });

  it("keeps data as data: ANSI goes, newlines and :: are escaped", () => {
    const command = workflowCommand(
      {
        level: "error",
        title: "::error::x\nnext",
        message: [["\u001b[31m", t.subject("a\nb"), " ::warning::y"]],
      },
      "koopla",
    );
    expect(command).toBe(
      "::error title=%3A%3Aerror%3A%3Ax\\x0anext::a\\x0ab ::warning::y",
    );
    expect(command.split("\n")).toHaveLength(1);
  });

  it("writes an annotation without a location for the run itself", () => {
    expect(
      workflowCommand(
        { level: "notice", title: "E-X", message: ["a", "b"] },
        "koopla",
      ),
    ).toBe("::notice title=E-X::a%0Ab");
  });
});

describe("--format", () => {
  it("frames the run in stop and resume commands, then annotates", async () => {
    const { exit, out } = await stdout(["check", "--format", "github"]);
    expect(exit).toBe(0);
    expect(out.split("\n")).toEqual([
      `::stop-commands::${RANDOM_TOKEN}`,
      "ok    Checked ::error::x",
      `::${RANDOM_TOKEN}::`,
      "::warning file=apps/budget/koopla.json,line=21,col=9,title=add_row input.rowId is a breaking change::string → integer%0ANo rule uses it.",
      "",
    ]);
  });

  it("annotates a failed check with its code, message and docs", async () => {
    const { exit, out } = await stdout([
      "check",
      "--format",
      "github",
      "--outcome",
      "failed",
    ]);
    expect(exit).toBe(1);
    expect(out.trimEnd().split("\n").at(-1)).toBe(
      "::error title=E-RULES-INCOMPATIBLE::1 breaking change · 1 rule would break%0Ahttps://koopla.dev/docs/errors/rules-incompatible",
    );
  });

  it("annotates a thrown error, after the error block", async () => {
    const { exit, out, err } = await stdout([
      "check",
      "--format",
      "github",
      "--outcome",
      "thrown",
    ]);
    expect(exit).toBe(2);
    expect(err).toContain("error --outcome is thrown");
    expect(out.trimEnd().split("\n").slice(-3)).toEqual([
      `::${RANDOM_TOKEN}::`,
      expect.stringMatching(/^::warning /u),
      "::error title=E-BAD-ARGUMENT::--outcome is thrown%0Ahttps://koopla.dev/docs/errors/bad-argument",
    ]);
  });

  it("writes no second annotation for an error one already reports", async () => {
    const { exit, out } = await stdout([
      "check",
      "--format",
      "github",
      "--outcome",
      "reported",
    ]);
    expect(exit).toBe(2);
    expect(out.trimEnd().split("\n").slice(-3)).toEqual([
      `::${RANDOM_TOKEN}::`,
      expect.stringMatching(/^::warning /u),
      "::error file=koopla.json,line=4,title=The argument at line 4::It is thrown.",
    ]);
  });

  it("text is the default, and writes no workflow commands", async () => {
    for (const argv of [["check"], ["check", "--format", "text"]]) {
      const { exit, out } = await stdout(argv);
      expect(exit).toBe(0);
      expect(out).toBe("ok    Checked ::error::x\n");
    }
  });

  it("refuses a format the command doesn't have", async () => {
    const { exit, err } = await stdout(["check", "--format", "xml"]);
    expect(exit).toBe(2);
    expect(err).toBe(
      [
        'error check has no format "xml"',
        "      why: --format takes text or github.",
        "      try: for pull-request annotations: koopla check --format github",
        "      code: E-BAD-ARGUMENT  docs: https://koopla.dev/docs/errors/bad-argument",
        "",
      ].join("\n"),
    );
  });

  it("refuses github with --json: one machine format per run", async () => {
    const { exit, host } = await capture(
      ["check", "--format", "github"],
      "json",
      { commands },
    );
    expect(exit).toBe(2);
    const json = JSON.parse(host.text("stdout")) as Record<string, unknown>;
    expect(json).toMatchObject({
      ok: false,
      error: {
        code: "E-BAD-ARGUMENT",
        message: "--format github and --json can't be used together",
        why: "Each is a machine format, and a run prints one.",
        try: [
          {
            label: "pull-request annotations",
            command: "koopla check --format github",
          },
          { label: "or JSON", command: "koopla check --json" },
        ],
      },
    });
    expect(host.text("stdout")).not.toContain("::stop-commands::");
  });

  it("is an unknown flag on a command without formats", async () => {
    const { exit, err } = await stdout(["plain", "--format", "github"]);
    expect(exit).toBe(2);
    expect(err).toContain("error Unknown flag --format");
  });

  it("is listed in the help of a command with formats only", async () => {
    const withFormats = await stdout(["check", "--help"]);
    expect(withFormats.out).toMatch(
      /--format <text\|github> +github adds annotations to pull requests/u,
    );
    const without = await stdout(["plain", "--help"]);
    expect(without.out).not.toContain("--format");
  });

  it("isn't passed to the command as a flag", async () => {
    const seen: unknown[] = [];
    const spy = defineCommand({
      path: ["spy"],
      group: "contracts",
      summary: "Records its flags",
      formats: ["github"],
      flags: {},
      run: ({ flags }) => {
        seen.push(flags);
        return Promise.resolve(done({}));
      },
    });
    const host = fakeHost();
    await run(["spy", "--format", "github"], "0.1.0", host, [spy]);
    expect(seen).toEqual([{}]);
  });
});
