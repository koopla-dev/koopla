// Test-only commands that stand in for the artboards' commands until each
// command's issue builds the real one (ADR-0006 §9).
import { HubUnreachableError, count, t, type Ui } from "../../src/kit/index.js";
import {
  defineCommand,
  done,
  type Command,
  type Group,
  type Result,
} from "../../src/router/index.js";

/** A command that only exists to be listed in help. */
export function listed(
  path: [string, ...string[]],
  group: Group,
  summary: string,
): Command {
  return defineCommand({
    path,
    group,
    summary,
    flags: {},
    run: () => Promise.resolve(done({})),
  });
}

/** The P1 commands, with the artboard's summaries. */
export const p1Commands = [
  listed(["init"], "start", "Describe this app in koopla.json"),
  listed(["pair"], "start", "Connect this app to a hub"),
  listed(["rules", "apply"], "rules", "Apply rule files to the hub"),
  listed(
    ["rules", "rollback"],
    "rules",
    "Restore the rules from before the last apply",
  ),
];

/** Every command on the help artboard, in its order. */
export const artboardCommands = [
  listed(["init"], "start", "Describe this app in koopla.json"),
  listed(["pair"], "start", "Connect this app to a hub"),
  listed(["dev"], "start", "Watch apps, events and rules live"),
  listed(["rules", "apply"], "rules", "Apply rule files to the hub"),
  listed(["rules", "test"], "rules", "Dry-run rules against sample events"),
  listed(["test"], "contracts", "Check this app against its live contract"),
  listed(["hub", "start"], "hub", "Run a hub on this machine"),
  listed(["status"], "hub", "Hub health, offline apps and failing rules"),
];

/** The style guide's "one result, three audiences" sample. */
export const styleGuideSample = defineCommand({
  path: ["publish"],
  group: "start",
  summary: "The style guide's sample result",
  flags: {},
  run({ ui }) {
    ui.line(
      "done",
      ["Published ", t.subject("shop@2.4.1")],
      [count(3, "action"), count(2, "event")],
    );
    ui.line("done", [
      `${count(2, "rule")} use shop`,
      t.detail("all compatible"),
    ]);
    ui.warn({
      code: "W-SCHEMA-ANY",
      at: "/actions/refund_order/input/properties/reason",
      message: [
        t.subject("refund_order.input.reason"),
        " is any",
        t.detail("accepts any value for now"),
      ],
    });
    ui.next([{ command: t.koopla("dev") }]);
    return Promise.resolve(
      done({
        app: "shop",
        version: "2.4.1",
        published: { actions: 3, events: 2 },
        rules: { using: 2, compatible: 2 },
      }),
    );
  },
});

/** koopla pair, up to the hub-unreachable error on the help artboard. */
export const pairUnreachable = defineCommand({
  path: ["pair"],
  group: "start",
  summary: "Connect this app to a hub",
  flags: { hub: { type: "string", value: "<url>", help: "The hub's address" } },
  async run({ ui, flags }) {
    const hub = flags.hub ?? "http://localhost:7400";
    await ui.step("Looking for a hub", () =>
      Promise.reject(new HubUnreachableError(hub, "refused")),
    );
    return done({});
  },
});

/** A command whose run is the given function, for the kit's block tests. */
export function scenario(
  name: string,
  body: (ui: Ui) => void | Promise<void>,
  result: Result = {},
): Command {
  return defineCommand({
    path: [name],
    group: "start",
    summary: `Shows ${name}`,
    flags: {
      hub: { type: "string", help: "Answers the hub prompt" },
      actions: { type: "string", help: "Answers the actions prompt" },
    },
    async run({ ui }) {
      await body(ui);
      return done(result);
    },
  });
}
