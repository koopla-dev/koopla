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
const UP = "\u001b[A";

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
        ["app/api/orders/[id]/refund/route.ts:9"],
        { spaced: true },
      );
      ui.line(
        "done",
        [
          "Found ",
          t.subject("3"),
          " routes and ",
          t.subject("1"),
          " server action",
        ],
        ["in 0.4s"],
        { spaced: true },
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

  it("changes: a plan's rows right under their title, with no summary", async () => {
    await show("changes", (ui) => {
      ui.changes(t.subject("What koopla init would change"), [
        {
          change: "added",
          name: "row.archived",
          detail: [t.detail("event"), t.detail("src/events.ts:18")],
        },
        {
          change: "changed",
          name: "add_row",
          detail: [
            t.detail("input"),
            " adds note",
            t.detail("input.amount"),
            " is now ",
            t.type("string"),
            ", was ",
            t.type("number"),
          ],
        },
        {
          change: "removed",
          name: "Category",
          detail: [t.detail("schema"), t.detail("nothing uses it now")],
        },
      ]);
    });
  });

  it("aside: advice follows a separator in the default foreground", async () => {
    await show("aside-advice", (ui) => {
      ui.aside([
        "Didn't compare with the code",
        t.advice("install the app's dependencies to compare"),
      ]);
    });
  });

  it("plan-paused: ! rows with bullets under them, counted apart", async () => {
    await show("plan-paused", (ui) => {
      ui.plan(
        ["Plan ", t.detail("for hub.local"), t.detail("main@4f2a91c")],
        [
          {
            change: "changed",
            name: "invoice-on-order",
            detail: "adds map.lines",
            more: [t.detail("resumes with 12 held events")],
          },
          {
            change: "paused",
            name: "ship-on-paid",
            detail: [
              t.detail("stays paused by shop@2.4.1"),
              t.detail("4 events held"),
            ],
            notes: [
              "/map/order  reads id, which order.paid doesn't declare",
              "/map/total  total is a string, and create_shipment wants a number, so this wraps",
            ],
          },
          {
            change: "paused",
            name: "slack-on-paid",
            detail: [
              t.detail("stays paused by hand"),
              t.detail("pinned to slack@1.2.0"),
            ],
          },
        ],
        8,
      );
    });
  });

  it("aligned step results, titled at indent 0, and asides", async () => {
    await show("results", (ui) => {
      ui.section(
        [t.subject("Events"), t.detail("found in your webhook handlers")],
        [
          {
            symbol: "added",
            cells: ["order.paid", t.detail("app/api/stripe/route.ts:18")],
          },
          {
            symbol: "added",
            cells: ["refund.created", t.detail("lib/refunds.ts:42")],
          },
        ],
        { indent: 2 },
      );
      ui.blank();
      ui.section(
        null,
        [
          {
            symbol: "done",
            cells: [
              ["wrote ", t.subject("koopla.json")],
              [t.detail("3 actions"), t.detail("2 events")],
            ],
          },
          {
            symbol: "done",
            cells: [["wrote ", t.subject("AGENTS.md")], t.detail("the block")],
          },
        ],
        { indent: 0, column: 24 },
      );
      ui.aside("Claude Code reads CLAUDE.md, which doesn't import AGENTS.md", {
        quiet: true,
      });
      ui.blank();
      ui.aside([
        "Your code doesn't serve these yet. ",
        t.path("AGENTS.md"),
        " tells your coding tool how.",
      ]);
    });
  });

  it("warnings with a fix line, alone and under a result", async () => {
    await show("warnings", (ui) => {
      ui.line(
        "done",
        ["Built ", t.subject("5"), " schemas"],
        ["2 need a look"],
        {
          spaced: true,
        },
      );
      const gap = (name: string, type: string, source: string) => ({
        code: "W-SCHEMA-ANY" as const,
        at: `/actions/${name}`,
        message: [t.subject(name), " is ", t.type(type)],
        context: [source],
        fix: "It accepts any value for now. Type it in code or set it in koopla.json.",
        details: { file: source },
      });
      ui.warnUnder(
        [
          gap(
            "refund_order.input.reason",
            "any",
            "app/api/orders/[id]/refund/route.ts:9",
          ),
          gap("create_discount.output.rules", "a Map", "lib/discounts.ts:30"),
        ],
        "Each accepts any value for now. Type it in code or set it in koopla.json.",
      );
      ui.blank();
      ui.warn({
        code: "W-VERSION-UNCHANGED",
        message: [
          "koopla.json changes, and version is still ",
          t.subject("0.1.0"),
        ],
        fix: "If a hub already has 0.1.0, bump version: a major bump if it breaks callers.",
      });
    });
  });

  it("warnings of one kind, sharing one fix line", async () => {
    await show("warnings-shared-fix", (ui) => {
      ui.line("done", [t.subject("koopla.json"), " is up to date"]);
      ui.blank();
      const stale = (name: string, section: string) => ({
        code: "W-MANIFEST-STALE" as const,
        at: `/${section}/${name}`,
        message: [
          "koopla.json keeps ",
          t.subject(name),
          ", and init can't find its code",
        ],
        fix: ["Remove it with ", t.koopla("init"), ", or restore its code."],
        details: { name },
      });
      ui.warnAll(
        [stale("refund_order", "actions"), stale("order.shipped", "events")],
        ["Remove them with ", t.koopla("init"), ", or restore their code."],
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
        ["scopes", "actions:serve · events:publish"],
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

  it("next: said lists the step in --json only", async () => {
    await show(
      "next-json-only",
      (ui) => {
        ui.warn({
          code: "W-MANIFEST-DRIFT",
          message: "This checked koopla.json, which is behind the code",
          fix: ["Update it with ", t.koopla("init"), "."],
        });
        ui.next([{ command: t.koopla("init") }], { said: true });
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
            command: t.command("docker run -p 127.0.0.1:7400:7400 koopla/hub"),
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

  it("note with a link: one line when it fits", async () => {
    await show("note-link", (ui) => {
      ui.note(
        [
          t.detail("Logged in the audit log as"),
          " ",
          t.subject("the operator"),
        ],
        { link: "http://hub.local/audit?kind=replay" },
      );
    });
  });

  it("note with a link: the link on its own line when it doesn't", async () => {
    await show("note-link-wraps", (ui) => {
      ui.note(
        [
          t.detail("Logged in the audit log as"),
          " ",
          t.subject("the operator"),
        ],
        { link: "http://hub.acme.internal:7400/audit?kind=replay" },
      );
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

  it("blank lines around a prompt", async () => {
    await show(
      "confirm-spaced",
      async (ui) => {
        ui.line("done", "Built 5 schemas");
        ui.blank();
        await ui.confirm({ message: "Write these changes?", default: true });
        ui.blank();
        ui.line("done", "Wrote koopla.json");
      },
      { answers: ["\r"] },
    );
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

  it("choose with --yes takes the defaults, and lists them when one is left out", async () => {
    await show("choose-yes", actions, {}, ["--yes"]);
  });

  it("choose with --yes and every default chosen prints the answered line only", async () => {
    await show(
      "choose-yes-all",
      (ui: Ui) =>
        ui
          .choose({
            message: "Which of these should other apps be able to call?",
            flag: "actions",
            choices: [
              { value: "get_order", label: "get_order", chosen: true },
              { value: "refund_order", label: "refund_order", chosen: true },
            ],
          })
          .then((picked) => {
            ui.line("done", [
              "Picked ",
              t.subject(count(picked.length, "action")),
            ]);
          }),
      {},
      ["--yes"],
    );
  });

  it("choose with no terminal names the defaults as the flag's value", async () => {
    await snapshot(
      "block-choose-needs-answer",
      ["choose"],
      { commands: [scenario("choose", actions)] },
      ["piped", "json"],
    );
  });

  const sixty = (ui: Ui) =>
    ui
      .choose({
        message: "Which of these should other apps be able to call?",
        flag: "actions",
        choices: Array.from({ length: 60 }, (_, i) => ({
          value: i,
          label: `action_${String(i + 1).padStart(2, "0")}`,
          detail: `POST /api/things/${String(i + 1)}`,
          chosen: i % 4 === 0,
        })),
      })
      .then((picked) => {
        ui.line("done", ["Picked ", t.subject(count(picked.length, "action"))]);
      });

  it("a long choose list scrolls past 12 rows", async () => {
    await show("choose-long", sixty, {
      answers: [`${UP}${UP} \r`],
    });
  });

  it("a long choose list scrolled into the middle shows both ends", async () => {
    await show("choose-long-middle", sixty, {
      answers: [`${DOWN.repeat(20)} \r`],
    });
  });
});

describe("errors", () => {
  class ListedProblems extends CliError {
    readonly code = "E-BAD-ARGUMENT";
  }

  it("an error with a list of problems", async () => {
    await show("error-list", () => {
      throw new ListedProblems({
        title: "2 flags have invalid values",
        list: [
          [t.subject("--hub"), "  isn't a URL"],
          [t.subject("--timeout"), "  isn't a number of seconds"],
        ],
        tries: [
          { label: "see its flags", command: t.koopla("pair", "--help") },
        ],
        details: { flags: ["--hub", "--timeout"] },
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

describe("blocks koopla test uses (ADR-0021 §4.2)", () => {
  it("results: per-column gaps, continuation rows, tags and details", async () => {
    await show("columns", (ui) => {
      ui.section(
        null,
        [
          {
            symbol: "failed",
            cells: [
              "add_row",
              "input.amount",
              t.detail("number → string"),
              t.bad("breaking"),
            ],
          },
          {
            symbol: "attention",
            cells: [
              "sync_row",
              "input.rowId",
              t.detail("string → integer"),
              t.attention("breaking"),
            ],
            details: ["no rule uses it"],
          },
          {
            symbol: "done",
            cells: ["sync_row", "output", t.detail("2 safe additions")],
          },
          { symbol: "done", cells: ["46 other parts match"] },
        ],
        { indent: 2, gaps: [4, 2, 4], flush: true },
      );
      ui.blank();
      ui.line(null, t.subject("Rules this would break"), [], { indent: 2 });
      ui.section(
        null,
        [
          {
            symbol: "failed",
            cells: [
              "invoice-to-budget",
              t.detail("maps $.amount → add_row.amount"),
            ],
          },
          {
            symbol: null,
            cells: ["", t.detail("doesn't set add_row.category, now required")],
          },
        ],
        { indent: 2, gaps: [3], flush: true },
      );
    });
  });

  it("a line with its fix, and a note right under a line", async () => {
    await show("fix-and-note", (ui) => {
      ui.line(
        "failed",
        [
          t.subject("hub.local"),
          " already has ",
          t.subject("budget@3.1.0"),
          ", and it's different",
        ],
        [],
        {
          fix: "Set version to 4.0.0 in koopla.json, or the deploy gets version_conflict.",
        },
      );
      ui.blank();
      ui.line("done", [t.good("No breaking changes")], ["4 passed", "0.5s"]);
      ui.note(
        [t.detail("exit code 0"), t.detail("koopla.dev/docs/contracts")],
        {
          under: true,
        },
      );
    });
  });
});
