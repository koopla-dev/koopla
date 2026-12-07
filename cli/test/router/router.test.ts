// Routing, flags, did-you-mean and generated help (ADR-0006 §4).
import { describe, expect, it } from "vitest";
import { run } from "../../src/cli.js";
import { t } from "../../src/kit/index.js";
import {
  closest,
  defineCommand,
  distance,
  done,
  failed,
  route,
  type Command,
} from "../../src/router/index.js";
import { p1Commands } from "../support/commands.js";
import { fakeHost } from "../support/host.js";
import { capture, snapshot, VERSION } from "../support/modes.js";

const seen: { args?: readonly string[]; flags?: unknown }[] = [];
const rulesApply = defineCommand({
  path: ["rules", "apply"],
  group: "rules",
  summary: "Apply rule files to the hub",
  args: [{ name: "dir", help: "The folder of rule files", required: true }],
  flags: {
    hub: { type: "string", value: "<url>", help: "The hub to apply them to" },
    "dry-run": { type: "boolean", help: "Show the plan without applying it" },
  },
  run({ args, flags, ui }) {
    seen.push({ args, flags });
    ui.line("done", ["Applied in ", t.subject("0.3s")]);
    return Promise.resolve(done({ applied: 4 }));
  },
});
const rulesTest = defineCommand({
  path: ["rules"],
  group: "rules",
  summary: "List rules",
  flags: {},
  run: () => Promise.resolve(done({})),
});
const commands: readonly Command[] = [
  rulesTest,
  rulesApply,
  ...p1Commands.slice(0, 2),
];

describe("route", () => {
  it("matches the longest command path", () => {
    expect(route(["rules", "apply", "rules/"], commands)).toMatchObject({
      kind: "run",
      command: { path: ["rules", "apply"] },
      args: ["rules/"],
    });
  });

  it("takes global flags before or after the command", () => {
    for (const argv of [
      ["--json", "rules", "apply", "x"],
      ["rules", "apply", "x", "--json", "-y"],
    ]) {
      expect(route(argv, commands)).toMatchObject({
        kind: "run",
        args: ["x"],
        flags: {},
      });
    }
  });

  it("passes the command's own flags, typed", () => {
    expect(
      route(
        ["rules", "apply", "x", "--hub", "http://h", "--dry-run"],
        commands,
      ),
    ).toMatchObject({
      flags: { hub: "http://h", "dry-run": true },
    });
  });

  it("reads --help on a command, and --version or nothing at the root", () => {
    expect(route(["rules", "apply", "--help"], commands)).toMatchObject({
      kind: "help",
      command: { path: ["rules", "apply"] },
    });
    expect(route([], commands)).toEqual({ kind: "help" });
    expect(route(["-v"], commands)).toEqual({ kind: "version" });
  });

  it.each([
    [
      ["rule", "apply"],
      "E-UNKNOWN-COMMAND",
      { input: "rule apply", suggestion: "rules apply" },
    ],
    [["piar"], "E-UNKNOWN-COMMAND", { input: "piar", suggestion: "pair" }],
    [["deploy", "now"], "E-UNKNOWN-COMMAND", { input: "deploy" }],
    [["pair", "--hbu", "x"], "E-UNKNOWN-FLAG", { flag: "--hbu" }],
    [
      ["rules", "apply", "x", "--hbu", "y"],
      "E-UNKNOWN-FLAG",
      { flag: "--hbu", suggestion: "--hub" },
    ],
    [["rules", "apply"], "E-BAD-ARGUMENT", { argument: "<dir>" }],
    [["rules", "apply", "x", "y"], "E-BAD-ARGUMENT", { argument: "y" }],
    [["rules", "apply", "x", "--hub"], "E-BAD-ARGUMENT", { argument: "--hub" }],
    [
      ["rules", "apply", "x", "--json=yes"],
      "E-BAD-ARGUMENT",
      { argument: "--json" },
    ],
    [["--version", "--nope"], "E-UNKNOWN-FLAG", { flag: "--nope" }],
    [["pair", "--version"], "E-UNKNOWN-FLAG", { flag: "--version" }],
  ])("%j fails with %s", (argv, code, details) => {
    expect(() => route(argv, commands)).toThrow(
      expect.objectContaining({ code, details }) as Error,
    );
  });
});

describe("an optional argument that repeats: [id...]", () => {
  const replay = defineCommand({
    path: ["replay"],
    group: "hub",
    summary: "Run failed calls again",
    args: [{ name: "id", help: "Event or call ids", repeats: true }],
    flags: { app: { type: "string", value: "<app>", help: "An app" } },
    run: () => Promise.resolve(done({})),
  });

  it.each([
    [["replay"], []],
    [["replay", "a"], ["a"]],
    [
      ["replay", "a", "b", "--app", "budget", "c"],
      ["a", "b", "c"],
    ],
  ])("%j takes %j", (argv, args) => {
    expect(route(argv, [replay])).toMatchObject({ kind: "run", args });
  });

  it("shows as [id...] in usage, and repeats in --json's help", async () => {
    const { host } = await capture(["replay", "--help"], "no-color", {
      commands: [replay],
    });
    expect(host.text("stdout")).toContain("koopla replay [id...] [flags]");
    const json = await capture(["replay", "--help"], "json", {
      commands: [replay],
    });
    expect(JSON.parse(json.host.text("stdout"))).toMatchObject({
      usage: "koopla replay [id...] [flags]",
      args: [{ name: "id", required: false, repeats: true }],
    });
  });

  it("is only the last argument", () => {
    expect(() =>
      defineCommand({
        path: ["x"],
        group: "hub",
        summary: "x",
        args: [
          { name: "id", help: "ids", repeats: true },
          { name: "more", help: "more" },
        ],
        flags: {},
        run: () => Promise.resolve(done({})),
      }),
    ).toThrow("only the last argument repeats");
  });
});

describe("did you mean", () => {
  it.each([
    ["rule apply", "rules apply", 1],
    ["piar", "pair", 1],
    ["init", "init", 0],
    ["intt", "init", 1],
    ["abc", "xyz", 3],
  ])("distance(%j, %j) is %i", (a, b, d) => {
    expect(distance(a, b)).toBe(d);
  });

  it("suggests one close candidate, or none", () => {
    expect(closest("rule apply", ["rules apply", "rules test"])).toBe(
      "rules apply",
    );
    expect(closest("deploy", ["init", "pair"])).toBeUndefined();
    expect(closest("--dryrun", ["--hub", "--dry-run"])).toBe("--dry-run");
  });
});

describe("run", () => {
  it("--version prints the version alone", async () => {
    const host = fakeHost();
    expect(await run(["--version"], VERSION, host, [])).toBe(0);
    expect(host.text("stdout")).toBe("0.1.0\n");
    expect(host.text("stderr")).toBe("");
  });

  it("--version --json is an object", async () => {
    const host = fakeHost();
    expect(await run(["-v", "--json"], VERSION, host, [])).toBe(0);
    expect(JSON.parse(host.text("stdout"))).toEqual({
      ok: true,
      version: "0.1.0",
      warnings: [],
      next: [],
    });
  });

  it("koopla with no arguments prints help and exits 0", async () => {
    const plain = await capture([], "piped", { commands });
    const help = await capture(["--help"], "piped", { commands });
    expect(plain.exit).toBe(0);
    expect(plain.host.text("stdout")).toBe(help.host.text("stdout"));
  });

  it("an empty registry still prints help", async () => {
    await snapshot("router-help-empty", ["--help"], { commands: [] });
  });

  it("generates a command's help from its specs", async () => {
    await snapshot("router-command-help", ["rules", "apply", "--help"], {
      commands,
    });
  });

  it("runs the command with its arguments and flags", async () => {
    seen.length = 0;
    const { exit } = await capture(
      ["rules", "apply", "rules/", "--dry-run"],
      "piped",
      { commands },
    );
    expect(exit).toBe(0);
    expect(seen).toEqual([{ args: ["rules/"], flags: { "dry-run": true } }]);
  });

  it.each([
    ["router-unknown-flag", ["rules", "apply", "x", "--hbu", "y"]],
    ["router-unknown-command", ["deploy"]],
    ["router-missing-argument", ["rules", "apply"]],
  ])("%s", async (name, argv) => {
    await snapshot(name, argv, { commands });
  });

  // E-INTERNAL stands in for a check's code until BORG-409 adds the first one.
  it("an unknown flag suggests the whole corrected command", async () => {
    const { host } = await capture(
      ["rules", "apply", "x", "--hbu=y"],
      "piped",
      { commands },
    );
    expect(host.text("stderr")).toContain(
      "      try: koopla rules apply x --hub=y\n",
    );
  });

  it("an unexpected error suggests running the same command with KOOPLA_DEBUG", async () => {
    const boom = defineCommand({
      path: ["boom"],
      group: "start",
      summary: "Throws",
      flags: {},
      run: () => Promise.reject(new Error("boom")),
    });
    const { host } = await capture(["boom", "--yes"], "piped", {
      commands: [boom],
      env: { npm_command: "exec" },
    });
    expect(host.text("stderr")).toContain(
      "try: run it again with: KOOPLA_DEBUG=1 npx koopla boom --yes\n",
    );
  });

  it("a failed check exits with its code and puts error in the JSON", async () => {
    const check = defineCommand({
      path: ["check"],
      group: "contracts",
      summary: "A check that finds problems",
      flags: {},
      run: ({ ui }) => {
        ui.line("failed", [t.bad("4 breaking changes")], ["2 passed"]);
        return Promise.resolve(
          failed(
            { breaking: 4, passed: 2 },
            { code: "E-INTERNAL", message: "4 breaking changes" },
          ),
        );
      },
    });
    await snapshot("router-failed-check", ["check"], { commands: [check] });
    const { host, exit } = await capture(["check"], "json", {
      commands: [check],
    });
    expect(exit).toBe(1);
    expect(JSON.parse(host.text("stdout"))).toEqual({
      ok: false,
      breaking: 4,
      passed: 2,
      error: {
        code: "E-INTERNAL",
        message: "4 breaking changes",
        docs: "https://koopla.dev/docs/errors/internal",
      },
      warnings: [],
      next: [],
    });
  });

  it("KOOPLA_DEBUG prints the stack of an unexpected error", async () => {
    const boom = defineCommand({
      path: ["boom"],
      group: "start",
      summary: "Throws",
      flags: {},
      run: () => Promise.reject(new Error("boom")),
    });
    const { host, exit } = await capture(["boom"], "piped", {
      commands: [boom],
      env: { KOOPLA_DEBUG: "1" },
    });
    expect(exit).toBe(1);
    expect(host.text("stderr")).toMatch(/^Error: boom\n {4}at /mu);
  });
});
