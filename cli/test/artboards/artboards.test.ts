// Exact-text checks against the artboards and OUTPUT.md, for design review:
// the style guide's "one result, three audiences" and the help-and-errors
// board. Snapshot files of the same runs sit in test/__snapshots__.
import { describe, expect, it } from "vitest";
import {
  artboardCommands,
  p1Commands,
  pairUnreachable,
  styleGuideSample,
} from "../support/commands.js";
import { capture, render, snapshot } from "../support/modes.js";

const npx = { npm_command: "exec" };

describe("CLI style guide: one result, three audiences", () => {
  const invocation = { commands: [styleGuideSample], env: npx };

  it("in a terminal", async () => {
    const pretty = render(
      "pretty",
      await capture(["publish"], "pretty", invocation),
    );
    expect(pretty).toBe(
      [
        "",
        "{g}✓{/} Published {w}shop@2.4.1{/}  {d}3 actions · 2 events{/}",
        "{g}✓{/} 2 rules use shop{d} · all compatible{/}",
        "{y}!{/} {w}refund_order.input.reason{/} is any{d} · accepts any value for now{/}",
        "",
        "{g}┃{/} {w}Next{/}  {g}npx koopla dev{/}",
        "",
        "[exit 0]",
        "",
      ].join("\n"),
    );
  });

  it("with NO_COLOR", async () => {
    const { host, exit } = await capture(["publish"], "no-color", invocation);
    expect(exit).toBe(0);
    expect(host.text("stdout")).toBe(
      [
        "ok    Published shop@2.4.1  3 actions, 2 events",
        "ok    2 rules use shop, all compatible",
        "warn  refund_order.input.reason is any, accepts any value for now",
        "",
        "next  npx koopla dev",
        "",
      ].join("\n"),
    );
    expect(host.text("stderr")).toBe("");
  });

  it("with --json", async () => {
    const { host, exit } = await capture(["publish"], "json", invocation);
    expect(exit).toBe(0);
    expect(JSON.parse(host.text("stdout"))).toEqual({
      ok: true,
      app: "shop",
      version: "2.4.1",
      published: { actions: 3, events: 2 },
      rules: { using: 2, compatible: 2 },
      warnings: [
        {
          code: "W-SCHEMA-ANY",
          at: "/actions/refund_order/input/properties/reason",
          message:
            "refund_order.input.reason is any, accepts any value for now",
        },
      ],
      next: ["koopla dev"],
    });
    expect(Object.keys(JSON.parse(host.text("stdout")) as object)[0]).toBe(
      "ok",
    );
  });

  it("matches its snapshots in every mode", async () => {
    await snapshot("artboard-style-guide", ["publish"], invocation);
  });
});

describe("koopla --help and errors", () => {
  it("koopla --help lists every command on the artboard", async () => {
    const pretty = render(
      "pretty",
      await capture(["--help"], "pretty", { commands: artboardCommands }),
    );
    expect(pretty).toBe(
      [
        "",
        "  {w}koopla{/}{d} 0.1.0 · wire your apps together{/}",
        "",
        "  {w}Start{/}",
        "    init             {d}Describe this app in koopla.json{/}",
        "    pair             {d}Connect this app to a hub{/}",
        "    dev              {d}Watch apps, events and rules live{/}",
        "",
        "  {w}Rules{/}",
        "    rules apply      {d}Apply rule files to the hub{/}",
        "    rules test       {d}Dry-run rules against sample events{/}",
        "",
        "  {w}Contracts{/}",
        "    test             {d}Check this app against its live contract{/}",
        "",
        "  {w}Hub{/}",
        "    hub start        {d}Run a hub on this machine{/}",
        "    status           {d}Hub health, offline apps and failing rules{/}",
        "",
        "  {d}koopla <command> --help for options · koopla.dev/docs{/}",
        "",
        "[exit 0]",
        "",
      ].join("\n"),
    );
  });

  it("koopla rule apply suggests rules apply", async () => {
    const pretty = render(
      "pretty",
      await capture(["rule", "apply"], "pretty", { commands: p1Commands }),
    );
    expect(pretty).toBe(
      [
        "",
        '  {r}✕{/} {w}Unknown command "rule apply"{/}',
        "    Did you mean {g}koopla rules apply{/}?",
        "",
        "  {d}E-UNKNOWN-COMMAND · koopla.dev/docs/errors/unknown-command{/}",
        "",
        "[exit 2]",
        "",
      ].join("\n"),
    );
  });

  it("the suggestion is the first thing to try in plain mode and JSON", async () => {
    const piped = await capture(["rule", "apply"], "piped", {
      commands: p1Commands,
    });
    expect(piped.host.text("stderr")).toContain(
      "      try: koopla rules apply\n",
    );
    const json = await capture(["rule", "apply"], "json", {
      commands: p1Commands,
    });
    expect(JSON.parse(json.host.text("stdout"))).toMatchObject({
      error: {
        try: [{ label: "did you mean", command: "koopla rules apply" }],
        suggestion: "rules apply",
      },
    });
  });

  it("koopla pair can't reach a hub", async () => {
    const { host, exit } = await capture(["pair"], "pretty", {
      commands: [pairUnreachable],
    });
    expect(exit).toBe(3);
    expect(render("pretty", { host, exit })).toBe(
      [
        "",
        "  {r}✕{/} {w}Can't reach a hub at http://localhost:7400{/}",
        "    {d}Nothing is listening on port 7400.{/}",
        "",
        "    {w}Try{/}",
        "    {d}·{/} start one: {g}docker run -p 127.0.0.1:7400:7400 koopla/hub{/}",
        "    {d}·{/} or use another hub: {g}koopla pair --hub https://hub.acme.internal{/}",
        "",
        "  {d}E-HUB-UNREACHABLE · koopla.dev/docs/errors/hub-unreachable{/}",
        "",
        "[exit 3]",
        "",
      ].join("\n"),
    );
  });

  it("errors in plain mode are one record per line", async () => {
    const { host } = await capture(["pair"], "piped", {
      commands: [pairUnreachable],
    });
    expect(host.text("stdout")).toBe("");
    expect(host.text("stderr")).toBe(
      [
        "error Can't reach a hub at http://localhost:7400",
        "      why: Nothing is listening on port 7400.",
        "      try: start one: docker run -p 127.0.0.1:7400:7400 koopla/hub",
        "      try: or use another hub: koopla pair --hub https://hub.acme.internal",
        "      code: E-HUB-UNREACHABLE  docs: https://koopla.dev/docs/errors/hub-unreachable",
        "",
      ].join("\n"),
    );
  });

  it("errors in JSON carry code, why, what to try and docs", async () => {
    const { host, exit } = await capture(["pair"], "json", {
      commands: [pairUnreachable],
    });
    expect(exit).toBe(3);
    expect(JSON.parse(host.text("stdout"))).toEqual({
      ok: false,
      error: {
        code: "E-HUB-UNREACHABLE",
        message: "Can't reach a hub at http://localhost:7400",
        why: "Nothing is listening on port 7400.",
        try: [
          {
            label: "start one",
            command: "docker run -p 127.0.0.1:7400:7400 koopla/hub",
          },
          {
            label: "or use another hub",
            command: "koopla pair --hub https://hub.acme.internal",
          },
        ],
        docs: "https://koopla.dev/docs/errors/hub-unreachable",
        hub: "http://localhost:7400",
        reason: "refused",
      },
      warnings: [],
      next: [],
    });
  });

  it.each([
    ["artboard-help", ["--help"], artboardCommands],
    ["artboard-help-p1", ["--help"], p1Commands],
    ["artboard-unknown-command", ["rule", "apply"], p1Commands],
    ["artboard-hub-unreachable", ["pair"], [pairUnreachable]],
  ] as const)(
    "%s matches its snapshots in every mode",
    async (name, argv, commands) => {
      await snapshot(name, argv, { commands });
    },
  );
});
