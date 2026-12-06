// Every block of OUTPUT.md §9 in all five modes (ADR-0006 §7).
import { describe, it } from "vitest";
import {
  BadArgumentError,
  CliError,
  t,
  count,
  type Ui,
} from "../../src/kit/index.js";
import { scenario } from "../support/commands.js";
import { CTRL_C, type FakeHost } from "../support/host.js";
import { snapshot, type Invocation } from "../support/modes.js";

const DOWN = "\u001b[B";

async function show(
  name: string,
  body: (ui: Ui) => void | Promise<void>,
  invocation: Invocation = {},
  argv: readonly string[] = [],
): Promise<void> {
  await snapshot(`block-${name}`, [name, ...argv], {
    ...invocation,
    commands: [scenario(name, body)],
  });
}

describe("result blocks", () => {
  it("header", async () => {
    await show("header", (ui) => {
      ui.header("describe this app so other apps can use it");
    });
  });

  it("result, warning and status lines", async () => {
    await show("lines", (ui) => {
      ui.line(
        "done",
        ["wrote ", t.subject("koopla.json")],
        [count(3, "action"), count(2, "event"), count(5, "schema")],
      );
      ui.line(
        "done",
        ["Detected ", t.subject("Next.js 15")],
        ["app router", "TypeScript", "pnpm"],
      );
      ui.line("done", [
        "Built ",
        t.subject("5"),
        " schemas",
        t.detail("1 needs a look"),
      ]);
      ui.line("failed", [t.bad("4 breaking changes")], ["2 passed", "0.6s"]);
      ui.line(
        "attention",
        [t.subject("refund_order.input.reason"), " is ", t.type("any")],
        [["set to string for now, edit it in ", t.path("koopla.json")]],
      );
      ui.line("live", [
        t.subject("shop"),
        " is paired with ",
        t.subject("hub.local"),
      ]);
      ui.line(
        "offline",
        [t.subject("mailer"), " is offline"],
        ["last seen 3m ago"],
      );
      ui.line(null, [
        "shop.refund.created ",
        t.symbol("flowsTo"),
        " mailer.send_email",
      ]);
    });
  });

  it("sections, titled and not", async () => {
    await show("section", (ui) => {
      ui.section(null, [
        { symbol: "done", cells: ["notify-on-refund", t.detail("live")] },
        {
          symbol: "done",
          cells: [
            "invoice-on-order",
            [
              t.detail("updated"),
              t.detail("the next event uses the new mapping"),
            ],
          ],
        },
        {
          symbol: "done",
          cells: [
            "old-weekly-digest",
            [t.detail("removed"), t.detail("no queued calls")],
          ],
        },
      ]);
      ui.blank();
      ui.section("Rules this would break", [
        {
          symbol: "failed",
          cells: [
            "invoice-to-budget",
            t.detail("maps $.amount (number) → add_row.amount"),
          ],
        },
        {
          symbol: "failed",
          cells: [
            "expenses-to-budget",
            t.detail("maps $.currency → add_row.currency"),
          ],
        },
      ]);
      ui.blank();
      ui.section(null, [
        { symbol: "done", cells: ["add_row", "input matches"] },
        {
          symbol: "failed",
          cells: [
            "add_row",
            "output.amount",
            t.detail("number → string"),
            t.bad("breaking"),
          ],
        },
        {
          symbol: "done",
          cells: ["sync_row", "output", t.detail("2 safe additions")],
        },
      ]);
    });
  });

  it("plan", async () => {
    await show("plan", (ui) => {
      ui.plan(
        ["Plan ", t.detail("for hub.local"), t.detail("main@4f2a91c")],
        [
          {
            change: "added",
            name: "notify-on-refund",
            detail: [
              "shop.refund.created ",
              t.symbol("flowsTo"),
              " mailer.send_email",
            ],
          },
          {
            change: "changed",
            name: "invoice-on-order",
            detail: "adds map.lines (sku, qty, price)",
          },
          {
            change: "changed",
            name: "notes-to-crm",
            detail: "retry.attempts 3 → 5",
          },
          {
            change: "removed",
            name: "old-weekly-digest",
            detail: [
              t.detail("no longer in rules/"),
              t.detail("last ran 41 days ago"),
            ],
          },
        ],
        10,
      );
    });
  });

  it("key-value fields, with an empty value", async () => {
    await show("fields", (ui) => {
      ui.line("live", [
        t.subject("shop"),
        " is paired with ",
        t.subject("hub.local"),
      ]);
      ui.fields([
        ["scopes", [t.detail("actions:serve"), t.detail("events:publish")]],
        ["dashboard", t.link("http://localhost:7400/apps/shop")],
        ["description", ""],
      ]);
    });
  });

  it("next: one step", async () => {
    await show(
      "next-one",
      (ui) => {
        ui.line("done", ["Applied in ", t.subject("0.3s")]);
        ui.next([{ command: t.koopla("dev") }]);
      },
      { env: { npm_command: "exec" } },
    );
  });

  it("next: numbered steps, then a closing note", async () => {
    await show(
      "next-many",
      (ui) => {
        ui.line("done", ["wrote ", t.subject("koopla.json")], ["3 actions"]);
        ui.next([
          {
            label: "Run a hub",
            command: t.command("docker run -p 7400:7400 koopla/hub"),
          },
          { label: "Pair this app", command: t.koopla("pair") },
          { label: "Watch it live", command: t.koopla("dev") },
        ]);
        ui.note([
          t.detail("Docs koopla.dev/docs/quickstart"),
          t.detail("add --json for machine-readable output"),
        ]);
      },
      { env: { npm_command: "exec" } },
    );
  });

  it("note with a command to copy", async () => {
    await show("note", (ui) => {
      ui.note([
        "The SDK connects when your app starts. Run ",
        t.koopla("dev"),
        " to watch traffic.",
      ]);
    });
  });
});

describe("progress", () => {
  it("a step with retries, then its result", async () => {
    await show("step", async (ui) => {
      await ui.step("Checking the code", (step) => {
        step.retrying("Can't reach the hub, trying again in 2s (2 of 5)");
        return Promise.resolve();
      });
      ui.line("done", ["Code accepted", t.detail("single use, now spent")]);
    });
  });

  it("a slow step clears its spinner", async () => {
    await show("step-slow", async (ui) => {
      await ui.step(
        "Publishing manifest",
        () => new Promise((resolve) => setTimeout(resolve, 250)),
      );
      ui.line(
        "done",
        ["Published ", t.subject("shop@2.4.1")],
        ["3 actions", "2 events"],
      );
    });
  });
});

describe("prompts", () => {
  const confirm = (ui: Ui) =>
    ui
      .confirm({ message: "Apply to hub.local?", default: false })
      .then((yes) => {
        ui.line(
          yes ? "done" : "attention",
          yes ? "Applied" : "Nothing applied",
        );
      });

  it("confirm, answered in the terminal", async () => {
    await show("confirm", confirm, { answers: ["y\r"] });
  });

  it("confirm with --yes", async () => {
    await snapshot("block-confirm-yes", ["confirm", "--yes"], {
      commands: [scenario("confirm", confirm)],
    });
  });

  const hub = (ui: Ui) =>
    ui
      .input({
        message: "Hub address",
        hint: "found one running on localhost:7400",
        default: "http://localhost:7400",
        flag: "hub",
        answer: "link",
        validate: (value) => (URL.canParse(value) ? undefined : "isn't a URL"),
      })
      .then((value) => {
        ui.line("done", ["Using ", t.link(value)]);
      });

  it("input, taking the default in the terminal", async () => {
    await show("input", hub, { answers: ["\r"] });
  });

  it("input, re-asking after an invalid answer", async () => {
    await show("input-invalid", hub, {
      answers: ["nope\r", "https://hub.acme.internal\r"],
    });
  });

  it("input answered by its flag", async () => {
    await show("input-flag", hub, {}, ["--hub", "https://hub.acme.internal"]);
  });

  it("input with a flag value that fails validation", async () => {
    await show("input-flag-invalid", hub, {}, ["--hub", "nope"]);
  });

  const actions = (ui: Ui) =>
    ui
      .choose({
        message: "Which of these should other apps be able to call?",
        flag: "actions",
        choices: [
          {
            value: "refund_order",
            label: "refund_order",
            detail: "POST /api/orders/[id]/refund",
            chosen: true,
          },
          {
            value: "get_order",
            label: "get_order",
            detail: "GET  /api/orders/[id]",
            chosen: true,
          },
          {
            value: "list_products",
            label: "list_products",
            detail: "GET  /api/products",
            chosen: false,
          },
          {
            value: "create_discount",
            label: "create_discount",
            detail: [t.detail("server action"), t.detail("lib/discounts.ts")],
            chosen: true,
          },
        ],
      })
      .then((picked) => {
        ui.line("done", ["Publishing ", t.subject(picked.join(", "))]);
      });

  it("choose, toggled with the keyboard", async () => {
    await show("choose", actions, { answers: [`${DOWN}${DOWN} ${DOWN} \r`] });
  });

  it("choose answered by its flag", async () => {
    await show("choose-flag", actions, {}, [
      "--actions",
      "get_order,list_products",
    ]);
  });

  it("choose with --yes takes the defaults", async () => {
    await show("choose-yes", actions, {}, ["--yes"]);
  });
});

describe("errors", () => {
  class ManifestLike extends CliError {
    readonly code = "E-BAD-ARGUMENT";
  }

  it("an error with a list of problems", async () => {
    await show("error-list", () => {
      throw new ManifestLike({
        title: [t.subject("koopla.json"), " isn't a valid manifest"],
        why: "2 problems",
        list: [
          [
            t.path("/actions/refund/input"),
            "  $ref names nothing in this manifest",
          ],
          [t.path("/events/order.paid"), "  has no payload"],
        ],
        tries: [{ label: "check it", command: t.koopla("init", "--check") }],
        details: {
          problems: [
            {
              code: "unresolved_ref",
              at: "/actions/refund/input",
              message: "$ref names nothing in this manifest",
            },
          ],
        },
      });
    });
  });

  it("a bad argument", async () => {
    await show("error-bad-argument", () => {
      throw new BadArgumentError("--hub", "isn't a URL", "pair");
    });
  });

  it("an unexpected exception becomes E-INTERNAL", async () => {
    await show("error-internal", () => {
      throw new TypeError(
        "Cannot read properties of undefined (reading 'name')",
      );
    });
  });
});

describe("cancelling", () => {
  const abortSoon = (reason: "SIGINT" | "SIGTERM") => (host: FakeHost) => {
    setTimeout(() => {
      host.abort(reason);
    }, 200);
  };
  const waitForAbort = (ui: Ui) =>
    ui.step("Publishing manifest", () => new Promise<void>(() => undefined));

  it("Ctrl-C during a spinner prints nothing more and exits 130", async () => {
    await show(
      "cancel-spinner",
      (ui) => waitForAbort(ui),
      { during: abortSoon("SIGINT") },
      [],
    );
  });

  it("SIGTERM exits 143", async () => {
    await show(
      "cancel-sigterm",
      (ui) => waitForAbort(ui),
      { during: abortSoon("SIGTERM") },
      [],
    );
  });

  it("Ctrl-C during a prompt exits 130", async () => {
    await show(
      "cancel-prompt",
      (ui) =>
        ui
          .confirm({ message: "Apply to hub.local?", default: false })
          .then(() => undefined),
      { answers: [CTRL_C] },
    );
  });

  it("Ctrl-C in a list exits 130", async () => {
    await show(
      "cancel-choose",
      (ui) =>
        ui
          .choose({
            message: "Pick",
            flag: "actions",
            choices: [{ value: 1, label: "one", chosen: true }],
          })
          .then(() => undefined),
      { answers: [CTRL_C] },
    );
  });
});
