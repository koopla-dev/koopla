// koopla rules apply in every state of spec cli-rules §12, each in pretty,
// no-color and json (ADR-0006 §9, ADR-0017 §10). The Designer reviews the
// pretty snapshots against the rules-apply artboard and the spec.
import type { CheckProblem } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { cleanApps } from "../support/apps.js";
import { scriptedHub } from "../support/hub.js";
import { capture, snapshot, type ModeName } from "../support/modes.js";
import {
  AFTER,
  BEFORE,
  DIGEST,
  ENV,
  INVOICE,
  INVOICE_LINES,
  NOTES,
  NOTES_FIVE,
  REFUND,
  UNCHANGED,
  project,
  rule,
  rulesInvocation,
  stored,
  yaml,
  type RulesState,
} from "../support/rule-files.js";
import {
  LOCAL,
  OPERATOR_TOKEN,
  daysAgo,
  minutesAgo,
  rulesHub,
  type Doc,
  type RulesHubOptions,
} from "../support/rules-hub.js";

interface State extends RulesState {
  /** Arguments after rules apply. */
  readonly argv?: readonly string[];
  /** Arguments after rules apply with --json: --yes by default. */
  readonly json?: readonly string[];
  readonly modes?: readonly ModeName[];
}

/** The board's hub: revision 1 holds the rules before, from main@1d0e9aa. */
const BOARD: RulesHubOptions = {
  history: [{ commit: "main@1d0e9aa", rules: stored(BEFORE) }],
  activity: {
    "old-weekly-digest": { lastRanAt: daysAgo(41) },
    "invoice-on-order": { lastRanAt: minutesAgo(2) },
    "notes-to-crm": { lastRanAt: minutesAgo(9) },
  },
};

/** A hub whose active set is the given rules and a folder of the others. */
function from(
  before: readonly Doc[],
  more: RulesHubOptions = {},
): RulesHubOptions {
  return {
    ...BOARD,
    history: [{ commit: "main@1d0e9aa", rules: stored(before) }],
    ...more,
  };
}

async function state(name: string, s: State): Promise<void> {
  const base = rulesInvocation({ hub: BOARD, ...s });
  const modes = s.modes ?? ["pretty", "no-color", "json"];
  const terminal = modes.filter((mode) => mode !== "json");
  if (terminal.length > 0)
    await snapshot(
      `commands/rules-apply.${name}`,
      ["rules", "apply", ...(s.argv ?? [])],
      { ...base, answers: s.answers ?? ["y\r"] },
      terminal,
    );
  if (modes.includes("json"))
    await snapshot(
      `commands/rules-apply.${name}`,
      ["rules", "apply", ...(s.json ?? [...(s.argv ?? []), "--yes"])],
      base,
      ["json"],
    );
}

/** The index the CLI sends a rule at: files sorted by path. */
function at(rules: readonly Doc[], id: string, pointer: string): string {
  const ids = rules.map((r) => String(r["rule"])).sort();
  return `/rules/${String(ids.indexOf(id))}/rule${pointer}`;
}

afterAll(cleanApps);

describe("koopla rules apply: the board", () => {
  it("apply: one rule of each kind, a yes, and the result", async () => {
    await state("apply", {});
  });

  it("sends every file with its source, the commit and basedOn", async () => {
    const hub = rulesHub(BOARD);
    const scripted = scriptedHub(hub.routes);
    const { exit } = await capture(
      ["rules", "apply", "--yes", "--json"],
      "json",
      {
        ...rulesInvocation({}),
        fetch: () => scripted.fetch,
        now: hub.now,
      },
    );
    expect(exit).toBe(0);
    expect(scripted.requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", `${LOCAL}/api/v1/hub`],
      ["GET", `${LOCAL}/api/v1/rules`],
      ["POST", `${LOCAL}/api/v1/rules/plan`],
      ["PUT", `${LOCAL}/api/v1/rules`],
    ]);
    const plan = scripted.requests[2]?.body as Record<string, unknown>;
    expect(plan["commit"]).toBe("main@4f2a91c");
    expect(plan["rules"]).toEqual(
      [...AFTER]
        .sort((a, b) => (String(a["rule"]) < String(b["rule"]) ? -1 : 1))
        .map((r) => ({ source: `rules/${String(r["rule"])}.yaml`, rule: r })),
    );
    expect(scripted.requests[3]?.body).toEqual({ ...plan, basedOn: 1 });
  });

  it("apply-yes: --yes prints the answer", async () => {
    await state("apply-yes", {
      argv: ["--yes"],
      modes: ["pretty", "no-color"],
    });
  });

  it("apply-no: nothing applied", async () => {
    await state("apply-no", {
      answers: ["n\r"],
      modes: ["pretty", "no-color"],
    });
  });

  it("no-changes: nothing is asked", async () => {
    await state("no-changes", { hub: from(AFTER) });
  });

  it("needs-answer: the plan prints, then the error", async () => {
    await state("needs-answer", {
      json: [],
      modes: ["piped", "json"],
    });
  });

  it("empty-folder: every rule removed, no rules left", async () => {
    await state("empty-folder", { project: project([]) });
  });
});

describe("koopla rules apply: help (§10)", () => {
  it("help", async () => {
    await state("help", { argv: ["--help"], json: ["--help"] });
  });
});

describe("koopla rules apply: the commit", () => {
  it("dirty: the warning and -dirty", async () => {
    await state("dirty", { git: "dirty" });
  });

  it("detached: the sha alone", async () => {
    await state("detached", { git: "detached" });
  });

  it("not-in-git", async () => {
    await state("not-in-git", { git: "none" });
  });

  it("plain-http: the token crosses the network", async () => {
    await state("plain-http", {
      argv: ["--hub", "http://hub.lan:7400"],
      hub: { ...BOARD, url: "http://hub.lan:7400" },
    });
  });
});

describe("koopla rules apply: wording the plan (§2)", () => {
  const changed = (
    name: string,
    before: Doc,
    after: Doc,
    more: RulesHubOptions = {},
  ) =>
    state(name, {
      hub: from([...UNCHANGED, before], more),
      project: project([...UNCHANGED, after]),
    });

  it("changes-several: the first change and +2 more", async () => {
    await changed("changes-several", NOTES, {
      ...NOTES_FIVE,
      on: "notes.note.saved",
      map: { body: "$.body" },
    });
  });

  it("moved: only the file moved", async () => {
    await state("moved", {
      hub: {
        ...BOARD,
        history: [
          {
            commit: "main@1d0e9aa",
            rules: [
              ...stored(UNCHANGED),
              { source: "rules/old/notes-to-crm.yaml", rule: NOTES },
            ],
          },
        ],
      },
      project: project([...UNCHANGED, NOTES]),
    });
  });

  it("moved-and-changed: the move counts in +N more", async () => {
    await state("moved-and-changed", {
      hub: {
        ...BOARD,
        history: [
          {
            commit: "main@1d0e9aa",
            rules: [
              ...stored(UNCHANGED),
              { source: "rules/old/notes-to-crm.yaml", rule: NOTES },
            ],
          },
        ],
      },
      project: project([...UNCHANGED, NOTES_FIVE]),
    });
  });

  const map = (m: Readonly<Record<string, string>>) => ({ ...INVOICE, map: m });
  const rows: readonly (readonly [string, Doc, Doc])[] = [
    ["change-on", INVOICE, { ...INVOICE, on: "shop.order.settled" }],
    [
      "change-adds-path",
      INVOICE,
      map({ ...(INVOICE["map"] as object), currency: "$.currency" }),
    ],
    ["change-adds", INVOICE, INVOICE_LINES],
    ["change-drops", INVOICE_LINES, INVOICE],
    [
      "change-path",
      INVOICE,
      map({ billTo: "$.billing.email", amount: "$.total" }),
    ],
    [
      "change-expression",
      INVOICE,
      map({ billTo: "$.customer.email", amount: "$round($.total, 2)" }),
    ],
    ["change-retry-default", NOTES, { ...NOTES, retry: undefined }],
    [
      "change-other",
      NOTES,
      { ...NOTES, retry: { attempts: 3, backoff: "exponential" } },
    ],
  ];
  it.each(rows)("%s", async (name, before, after) => {
    await changed(name, before, JSON.parse(JSON.stringify(after)) as Doc);
  });

  it("change-same-fields: the hub says changed, nothing differs", async () => {
    await changed("change-same-fields", INVOICE, INVOICE, {
      changed: ["invoice-on-order"],
    });
  });

  it("removed-never-ran", async () => {
    await state("removed-never-ran", {
      hub: from([...UNCHANGED, DIGEST], { activity: {} }),
      project: project(UNCHANGED),
    });
  });

  it("queued: removed and changed rules with calls still to go out", async () => {
    await state("queued", {
      hub: from(BEFORE, {
        activity: {
          "old-weekly-digest": { lastRanAt: minutesAgo(0), queued: 3 },
          "notes-to-crm": { lastRanAt: minutesAgo(4), queued: 1 },
        },
      }),
    });
  });

  it("long-id: an id over 32 keeps its own gap", async () => {
    const long = rule(
      "notify-the-finance-team-on-every-refund",
      "shop.refund.created",
      "mailer.send_email",
      { to: "$.customer.email" },
    );
    await state("long-id", { project: project([...AFTER, long]) });
  });

  it("hub-name-injection: the hub's name is cleaned", async () => {
    await state("hub-name-injection", {
      hub: { ...BOARD, name: "hub\u001b[31m.local\u0007" },
    });
  });
});

describe("koopla rules apply: paused and pinned rules (§2.6, ADR-0022 §8)", () => {
  /** ship-on-paid fails against shop's contract, which paused it. */
  const failing = (rules: readonly Doc[]): CheckProblem[] => [
    {
      code: "source_not_found",
      at: at(rules, "ship-on-paid", "/map/order"),
      message: "reads id, which order.paid doesn't declare",
    },
  ];
  /** Two unchanged rules that stay paused, one failing, one pinned. */
  const staying = (
    rules: readonly Doc[],
  ): NonNullable<RulesHubOptions["holds"]> => ({
    "ship-on-paid": { contract: { shop: "2.4.1" }, problems: failing(rules) },
    "slack-on-paid": { manual: true, pins: { slack: "1.2.0" } },
  });

  it("paused-stays: unchanged paused rules, with problems and a pin", async () => {
    await state("paused-stays", {
      hub: {
        ...BOARD,
        holds: staying(AFTER),
        activity: {
          ...BOARD.activity,
          "ship-on-paid": { lastRanAt: minutesAgo(30), held: 4 },
        },
      },
    });
  });

  it("paused-resumes: a changed rule resumes and releases its held events", async () => {
    await state("paused-resumes", {
      hub: {
        ...BOARD,
        holds: {
          "invoice-on-order": { contract: { invoicer: "2.0.0" } },
          "notes-to-crm": { manual: true },
        },
        activity: {
          ...BOARD.activity,
          "invoice-on-order": { lastRanAt: minutesAgo(2), held: 12 },
          "notes-to-crm": { lastRanAt: minutesAgo(9), held: 1 },
        },
      },
    });
  });

  it("paused-removed: a removed rule drops its held events", async () => {
    await state("paused-removed", {
      hub: {
        ...BOARD,
        holds: { "old-weekly-digest": { contract: { mailer: "3.0.0" } } },
        activity: {
          ...BOARD.activity,
          "old-weekly-digest": { lastRanAt: daysAgo(1), held: 3 },
        },
      },
    });
  });

  it("paused-no-changes: nothing is asked, and the paused rules show", async () => {
    await state("paused-no-changes", {
      hub: from(AFTER, {
        holds: staying(AFTER),
        activity: { "ship-on-paid": { lastRanAt: minutesAgo(30), held: 4 } },
      }),
    });
  });
});

describe("koopla rules apply: check failures (§6, §7)", () => {
  const problems = (rules: readonly Doc[]): CheckProblem[] => [
    {
      code: "source_not_found",
      at: at(rules, "invoice-on-order", "/map/billTo"),
      message: "reads customer.emial, which order.paid doesn't declare",
    },
    {
      code: "type_mismatch",
      at: at(rules, "invoice-on-order", "/map/amount"),
      message: "total is a string, and create_invoice wants a number",
    },
    {
      code: "action_not_found",
      at: at(rules, "notes-to-crm", "/call"),
      message: "crm has no action add_notes",
    },
  ];

  it("hub-invalid: grouped by file, with line and column", async () => {
    await state("hub-invalid", {
      hub: { ...BOARD, refuse: { problems: problems(AFTER) } },
    });
  });

  it("local-invalid: the CLI's own check, before any request", async () => {
    await state("local-invalid", {
      project: project(UNCHANGED, {
        "rules/digest.yaml": yaml({
          rule: "digest",
          call: "mailer.send_digest",
          map: { week: "$.week" },
          retry: { attempts: 3, delay: 5 },
        }),
      }),
    });
  });

  it("duplicate-id: both files with their rule: line", async () => {
    await state("duplicate-id", {
      project: project(AFTER, {
        "rules/zz-copy.yaml": yaml(REFUND),
      }),
    });
  });

  it("syntax: one file that isn't YAML", async () => {
    await state("syntax", {
      project: project(UNCHANGED, {
        "rules/invoice-on-order.yaml":
          "rule: invoice-on-order\non: shop.order.paid\ncall: invoicer.create_invoice\nmap:\n  billTo: $.customer.email\n  amount: total: 3\n",
      }),
    });
  });

  it("syntax-several: every broken file at once", async () => {
    await state("syntax-several", {
      project: project(UNCHANGED, {
        "rules/invoice-on-order.yaml": "rule: invoice-on-order\non: [shop\n",
        "rules/notes-to-crm.json": '{ "rule": "notes-to-crm",\n  "on": \n',
      }),
    });
  });

  it("multi-document: a file holds two rules", async () => {
    await state("multi-document", {
      project: project(UNCHANGED, {
        "rules/digests.yaml": `${yaml(DIGEST)}---\n${yaml({ ...DIGEST, rule: "monthly-digest" })}`,
      }),
    });
  });
});

describe("koopla rules apply: conflicts (§5)", () => {
  it("rules-changed: someone applied after this plan", async () => {
    await state("rules-changed", {
      hub: { ...BOARD, puts: ["rules_changed"] },
    });
  });

  it("contracts-changed-then-applied: checked again, then applied", async () => {
    await state("contracts-changed-then-applied", {
      hub: { ...BOARD, puts: ["contracts_changed"], took: 400 },
    });
  });

  it("contracts-changed-three: three in a row", async () => {
    await state("contracts-changed-three", {
      hub: {
        ...BOARD,
        puts: ["contracts_changed", "contracts_changed", "contracts_changed"],
      },
    });
  });

  it("contracts-changed-breaks: the re-check finds a problem", async () => {
    await state("contracts-changed-breaks", {
      hub: {
        ...BOARD,
        puts: ["contracts_changed"],
        refuse: {
          from: 2,
          problems: [
            {
              code: "source_not_found",
              at: at(AFTER, "notify-on-refund", "/map/to"),
              message:
                "reads customer.email, which refund.created doesn't declare",
            },
          ],
        },
      },
    });
  });
});

describe("koopla rules apply: errors (§9)", () => {
  it("token-missing", async () => {
    await state("token-missing", { env: { npm_command: "exec" } });
  });

  it("token-app-token: from .env.local", async () => {
    await state("token-app-token", {
      env: { npm_command: "exec" },
      project: project(AFTER, {
        ".env.local": `KOOPLA_OPERATOR_TOKEN=kpl_live_3f9a${"2c".repeat(30)}\n`,
      }),
    });
  });

  it("token-other: from the environment", async () => {
    await state("token-other", {
      env: { ...ENV, KOOPLA_OPERATOR_TOKEN: "hunter2" },
    });
  });

  it("token-refused: the hub doesn't accept it", async () => {
    await state("token-refused", {
      hub: {
        ...BOARD,
        answer: {
          status: 401,
          body: {
            type: "https://koopla.dev/docs/errors/unauthenticated",
            title: "unauthenticated",
            status: 401,
            detail: "Send a token.",
            code: "unauthenticated",
          },
        },
      },
    });
  });

  it("folder-missing: suggests rules/ when it exists", async () => {
    await state("folder-missing", { argv: ["rule"] });
  });

  it("folder-file: suggests its folder", async () => {
    await state("folder-file", { argv: ["rules/notes-to-crm.yaml"] });
  });

  it("folder-quoted: a folder with a space is quoted in tries", async () => {
    await state("folder-quoted", {
      argv: ["my rules"],
      hub: {
        ...BOARD,
        history: [
          { commit: "main@1d0e9aa", rules: stored(BEFORE, "my rules") },
        ],
        puts: ["rules_changed"],
      },
      project: project(
        [],
        Object.fromEntries(
          AFTER.map((r) => [`my rules/${String(r["rule"])}.yaml`, yaml(r)]),
        ),
      ),
    });
  });

  it("bad-hub-flag", async () => {
    await state("bad-hub-flag", { argv: ["--hub", "ftp://hub.local"] });
  });

  it("hub-unreachable", async () => {
    await state("hub-unreachable", {
      hub: { ...BOARD, answer: { fail: "refused" } },
    });
  });

  it("apply-timeout: the rules may have been applied", async () => {
    await state("apply-timeout", { hub: { ...BOARD, puts: ["timeout"] } });
  });

  it("not-a-hub", async () => {
    await state("not-a-hub", {
      hub: { ...BOARD, answer: { status: 200, body: "<html></html>" } },
    });
  });

  it("hub-error: the problem's detail and code", async () => {
    await state("hub-error", { hub: { ...BOARD, puts: ["error"] } });
  });

  it("never prints the token", async () => {
    for (const mode of ["pretty", "json"] as const) {
      const { host } = await capture(
        ["rules", "apply", ...(mode === "json" ? ["--yes"] : [])],
        mode,
        { ...rulesInvocation({ hub: BOARD }), answers: ["y\r"] },
      );
      expect(host.text("stdout") + host.text("stderr")).not.toContain(
        OPERATOR_TOKEN.slice(7),
      );
    }
  });
});
