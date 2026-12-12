// koopla rules pull in every state of spec cli-rules-pull §12, each in
// pretty, no-color and json (ADR-0006 §9, ADR-0026 §3). The Designer
// reviews the pretty snapshots against the spec.
import { chmodSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanApps, tempDir } from "../support/apps.js";
import { scriptedHub } from "../support/hub.js";
import { capture, snapshot, type ModeName } from "../support/modes.js";
import {
  BEFORE,
  DIGEST,
  ENV,
  INVOICE,
  INVOICE_LINES,
  NOTES,
  NOTES_FIVE,
  REFUND,
  project,
  rule,
  rulesInvocation,
  stored,
  yaml,
  type RulesState,
} from "../support/rule-files.js";
import {
  OPERATOR_TOKEN,
  minutesAgo,
  rulesHub,
  type Doc,
  type Draft,
  type RulesHubOptions,
} from "../support/rules-hub.js";

interface State extends RulesState {
  /** Arguments after rules pull. */
  readonly argv?: readonly string[];
  readonly modes?: readonly ModeName[];
}

const SYNC = rule(
  "sync-contacts",
  "crm.contact.updated",
  "mailer.add_contact",
  {
    email: "$.email",
  },
);
const OLD_DIGEST = rule(
  "old-digest",
  "shop.week.closed",
  "mailer.send_digest",
  {
    week: "$.week",
  },
);

/** The edit of invoice-on-order: adds map.lines, then +1 more. */
const INVOICE_DRAFT = { ...INVOICE_LINES, retry: { attempts: 2 } };
const NOTES_DRAFT = { ...NOTES, map: { text: "$.body", author: "$.author" } };
const SYNC_DRAFT = { ...SYNC, map: { email: "$.email", name: "$.name" } };

/** The hub of §1: the rules before, with sync-contacts in config/rules/. */
function hubWith(
  drafts: readonly Draft[],
  more: RulesHubOptions = {},
): RulesHubOptions {
  return {
    history: [
      {
        commit: "main@1d0e9aa",
        rules: [
          ...stored(BEFORE),
          { source: "config/rules/sync-contacts.yaml", rule: SYNC },
        ],
      },
    ],
    drafts,
    ...more,
  };
}

/** The repository of §1: rules/ as git has it, notes-to-crm edited. */
function repo(files: Readonly<Record<string, string>> = {}): () => string {
  return project(
    BEFORE.filter((r) => r["rule"] !== "notes-to-crm"),
    {
      "rules/notes-to-crm.yaml": yaml(NOTES_FIVE),
      "config/rules/sync-contacts.yaml": yaml(SYNC),
      ...files,
    },
  );
}

const SESSION: readonly Draft[] = [
  { rule: INVOICE_DRAFT, savedAt: minutesAgo(10) },
  { rule: REFUND, savedAt: minutesAgo(25) },
  { rule: NOTES_DRAFT, savedAt: minutesAgo(40) },
  {
    rule: SYNC_DRAFT,
    source: "config/rules/sync-contacts.yaml",
    savedAt: minutesAgo(50),
  },
  { rule: OLD_DIGEST, base: "old", savedAt: minutesAgo(90) },
];

async function state(name: string, s: State): Promise<void> {
  await snapshot(
    `commands/rules-pull.${name}`,
    ["rules", "pull", ...(s.argv ?? [])],
    rulesInvocation({ project: repo(), ...s }),
    s.modes ?? ["pretty", "no-color", "json"],
  );
}

/** One draft on the §1 hub. */
const only = (draft: Draft, more: RulesHubOptions = {}) =>
  hubWith([draft], more);

afterAll(cleanApps);

describe("koopla rules pull: the session (§1)", () => {
  it("session: one draft of each outcome", async () => {
    await state("session", { hub: hubWith(SESSION) });
  });

  it("help", async () => {
    await state("help", { argv: ["--help"] });
  });
});

describe("koopla rules pull: written (§2)", () => {
  it("written-edit", async () => {
    await state("written-edit", {
      hub: only({
        rule: {
          ...INVOICE,
          map: { ...(INVOICE["map"] as Doc), amount: "$.grand_total" },
        },
      }),
    });
  });

  it("written-new", async () => {
    await state("written-new", { hub: only({ rule: REFUND }) });
  });

  it("written-several-changes: +N more", async () => {
    await state("written-several-changes", {
      hub: only({ rule: INVOICE_DRAFT }),
    });
  });

  it("already: one new, one already in its file", async () => {
    await state("already", {
      hub: hubWith([{ rule: INVOICE_DRAFT }, { rule: REFUND }]),
      project: repo({ "rules/notify-on-refund.yaml": yaml(REFUND) }),
    });
  });

  it("nothing-new: every draft is already in its file", async () => {
    await state("nothing-new", {
      hub: hubWith([{ rule: INVOICE_DRAFT }, { rule: REFUND }]),
      project: repo({
        "rules/invoice-on-order.yaml": yaml(INVOICE_DRAFT),
        "rules/notify-on-refund.yaml": yaml(REFUND),
      }),
    });
  });

  it("dirty-file-comments-only: written, with its comments kept", async () => {
    await state("dirty-file-comments-only", {
      hub: only({ rule: INVOICE_DRAFT }),
      project: repo({
        "rules/invoice-on-order.yaml": `# Bills the customer.\n${yaml(INVOICE)}`,
      }),
    });
  });

  it("json-source: written as JSON", async () => {
    await state("json-source", {
      hub: hubWith([{ rule: REFUND, source: "rules/notify-on-refund.json" }]),
    });
  });
});

describe("koopla rules pull: nothing to pull (§5)", () => {
  it("no-drafts", async () => {
    await state("no-drafts", { hub: hubWith([]) });
  });

  it("stale-only", async () => {
    await state("stale-only", {
      hub: hubWith([{ rule: OLD_DIGEST, base: "old" }]),
    });
  });
});

describe("koopla rules pull: out of date (§4)", () => {
  it("stale-changed", async () => {
    await state("stale-changed", {
      hub: hubWith([{ rule: INVOICE_DRAFT, base: "old" }, { rule: REFUND }]),
    });
  });

  it("stale-removed", async () => {
    await state("stale-removed", {
      hub: hubWith([{ rule: OLD_DIGEST, base: "old" }, { rule: REFUND }]),
    });
  });

  it("stale-id-taken: two stale drafts", async () => {
    await state("stale-id-taken", {
      hub: hubWith([
        { rule: { ...INVOICE, call: "invoicer.draft_invoice" }, base: "none" },
        { rule: OLD_DIGEST, base: "old" },
      ]),
    });
  });
});

describe("koopla rules pull: not written (§3)", () => {
  it("file-differs: +1 more", async () => {
    await state("file-differs", {
      hub: only({ rule: NOTES_DRAFT }),
      project: repo({
        "rules/notes-to-crm.yaml": yaml({
          ...NOTES_FIVE,
          map: { text: "$.summary" },
        }),
      }),
    });
  });

  it("file-missing", async () => {
    await state("file-missing", {
      hub: only({ rule: INVOICE_DRAFT }),
      project: project(BEFORE.filter((r) => r !== INVOICE)),
    });
  });

  it("file-exists", async () => {
    await state("file-exists", {
      hub: only({ rule: REFUND }),
      project: repo({
        "rules/notify-on-refund.yaml": yaml({ ...REFUND, map: {} }),
      }),
    });
  });

  it("file-unreadable", async () => {
    await state("file-unreadable", {
      hub: only({ rule: INVOICE_DRAFT }),
      project: repo({
        "rules/invoice-on-order.yaml": "rule: invoice-on-order\non: [shop\n",
      }),
    });
  });

  it("several-documents", async () => {
    await state("several-documents", {
      hub: only({ rule: INVOICE_DRAFT }),
      project: repo({
        "rules/invoice-on-order.yaml": `${yaml(INVOICE)}---\n${yaml(DIGEST)}`,
      }),
    });
  });

  it("same-file: two drafts, one file", async () => {
    await state("same-file", {
      hub: hubWith([
        { rule: REFUND, source: "rules/refunds.yaml" },
        {
          rule: rule("crm-on-refund", "shop.refund.created", "crm.add_note"),
          source: "rules/refunds.yaml",
        },
      ]),
    });
  });

  it("unwritable: permission denied", async () => {
    await state("unwritable", {
      hub: only({ rule: REFUND, source: "rules/locked/notify-on-refund.yaml" }),
      project: () => {
        const dir = repo()();
        mkdirSync(join(dir, "rules/locked"));
        chmodSync(join(dir, "rules/locked"), 0o555);
        return dir;
      },
    });
  });

  it("outside-folder: names the folder to pull", async () => {
    await state("outside-folder", {
      hub: only({
        rule: SYNC_DRAFT,
        source: "config/rules/sync-contacts.yaml",
      }),
    });
  });

  it("outside-root-folder: the root holds them", async () => {
    await state("outside-root-folder", {
      hub: hubWith([
        { rule: REFUND, source: "refunds/notify-on-refund.yaml" },
        { rule: OLD_DIGEST, source: "digests/old-digest.yaml" },
      ]),
    });
  });

  it("outside-repository: a symlink out of the repository", async () => {
    const elsewhere = tempDir();
    await state("outside-repository", {
      hub: only({ rule: REFUND, source: "rules/shared/notify-on-refund.yaml" }),
      project: () => {
        const dir = repo()();
        symlinkSync(elsewhere, join(dir, "rules/shared"), "dir");
        return dir;
      },
    });
  });
});

describe("koopla rules pull: long and odd data (§8)", () => {
  it("long-id: over 32 keeps a 2-space gap", async () => {
    const long = rule(
      "notify-the-customer-when-a-refund-is-created",
      "shop.refund.created",
      "mailer.send_email",
      { to: "$.customer.email" },
    );
    await state("long-id", {
      hub: hubWith([
        { rule: long, source: "rules/notify-customer.yaml" },
        { rule: REFUND },
      ]),
    });
  });

  it("long-path: the file wraps, the change drops", async () => {
    await state("long-path", {
      hub: hubWith([
        {
          rule: REFUND,
          source: "rules/billing/refunds/notify-on-refund.yaml",
        },
        { rule: INVOICE_DRAFT },
      ]),
      columns: 60,
    });
  });

  it("folder-with-spaces: quoted in every command", async () => {
    await state("folder-with-spaces", {
      argv: ["my rules"],
      hub: {
        history: [
          { commit: "main@1d0e9aa", rules: stored(BEFORE, "my rules") },
        ],
        drafts: [
          { rule: INVOICE_DRAFT, source: "my rules/invoice-on-order.yaml" },
        ],
      },
      project: project(
        [],
        Object.fromEntries(
          BEFORE.map((r) => [`my rules/${String(r["rule"])}.yaml`, yaml(r)]),
        ),
      ),
    });
  });

  it("hub-name-injection: the hub's name is cleaned", async () => {
    await state("hub-name-injection", {
      hub: only(
        { rule: NOTES_DRAFT },
        { name: "evil\u001b[2J\u001b]8;;x\u0007hub" },
      ),
    });
  });

  it("source-injection: control characters, shown escaped, not written", async () => {
    await state("source-injection", {
      hub: only({ rule: REFUND, source: "rules/\u001b[31mred\u001b[0m.yaml" }),
    });
  });

  it("plain-http: W-PLAIN-HTTP first", async () => {
    await state("plain-http", {
      argv: ["--hub", "http://hub.lan:7400"],
      hub: only({ rule: REFUND }, { url: "http://hub.lan:7400" }),
    });
  });
});

describe("koopla rules pull: errors (§7)", () => {
  it("token-missing", async () => {
    await state("token-missing", {
      hub: only({ rule: REFUND }),
      env: { npm_command: "exec" },
    });
  });

  it("token-app-token", async () => {
    await state("token-app-token", {
      hub: only({ rule: REFUND }),
      env: { ...ENV, KOOPLA_OPERATOR_TOKEN: `kpl_live_3f9a${"2c".repeat(30)}` },
    });
  });

  it("folder-missing: suggests rules/", async () => {
    await state("folder-missing", {
      argv: ["rule"],
      hub: only({ rule: REFUND }),
    });
  });

  it("folder-file: suggests its folder", async () => {
    await state("folder-file", {
      argv: ["rules/notes-to-crm.yaml"],
      hub: only({ rule: REFUND }),
    });
  });

  it("folder-outside: outside the repository", async () => {
    await state("folder-outside", {
      argv: [".."],
      hub: only({ rule: REFUND }),
    });
  });

  it("hub-unreachable", async () => {
    await state("hub-unreachable", {
      hub: only({ rule: REFUND }, { answer: { fail: "refused" } }),
    });
  });

  it("not-a-hub", async () => {
    await state("not-a-hub", {
      hub: only(
        { rule: REFUND },
        { answer: { status: 200, body: "<html></html>" } },
      ),
    });
  });

  it("hub-error: couldn't list its drafts", async () => {
    await state("hub-error", {
      hub: only(
        { rule: REFUND },
        {
          draftsAnswer: {
            status: 500,
            body: {
              type: "https://koopla.dev/docs/errors/internal",
              title: "internal",
              status: 500,
              detail: "The database is locked.",
              code: "internal",
            },
          },
        },
      ),
    });
  });

  it("never prints the token", async () => {
    for (const mode of ["pretty", "json"] as const) {
      const { host } = await capture(
        ["rules", "pull"],
        mode,
        rulesInvocation({ project: repo(), hub: hubWith(SESSION) }),
      );
      expect(host.text("stdout") + host.text("stderr")).not.toContain(
        OPERATOR_TOKEN.slice(7),
      );
    }
  });
});

describe("koopla rules pull: the issue's done-when", () => {
  it("pulls an edit into a commented file, then apply lands it", async () => {
    const file = `# Bills the customer when an order is paid.
# Owner: billing

rule: invoice-on-order
call: invoicer.create_invoice   # the invoicer app
on:   shop.order.paid

map:
  # who pays
  billTo: $.customer.email
  amount: "$.total"     # quoted on purpose
`;
    const dir = repo({ "rules/invoice-on-order.yaml": file })();
    const hub = rulesHub(hubWith([{ rule: INVOICE_DRAFT }]));
    const scripted = scriptedHub(hub.routes);
    const run = (argv: readonly string[]) =>
      capture(argv, "json", {
        ...rulesInvocation({}),
        cwd: () => dir,
        fetch: () => scripted.fetch,
        now: hub.now,
      });

    const pulled = await run(["rules", "pull"]);
    expect(pulled.exit).toBe(0);
    expect(readFileSync(join(dir, "rules/invoice-on-order.yaml"), "utf8")).toBe(
      `${file.replace(
        `  amount: "$.total"     # quoted on purpose\n`,
        `  amount: "$.total"     # quoted on purpose\n  lines: "items.{ 'sku': sku, 'qty': qty }"\n`,
      )}retry:\n  attempts: 2\n`,
    );

    const applied = await run(["rules", "apply", "--yes"]);
    expect(applied.exit).toBe(0);
    const drafts = scripted.requests.length;
    const after = await run(["rules", "pull"]);
    expect(scripted.requests.length).toBeGreaterThan(drafts);
    expect(JSON.parse(after.host.text("stdout"))).toMatchObject({
      counts: { written: 0, already: 0, not_written: 0, stale: 0 },
      drafts: [],
    });
  });
});

describe("koopla rules pull: a changed sequence keeps its comments (BORG-491)", () => {
  // Rule 0.1 has no sequence, but a draft's definition is any object
  // (hub-api.schema.json RuleDraft), so a draft can change one.
  it("edits only the item that changed and the one appended", async () => {
    const tagged = (tags: readonly string[]): Doc => ({ ...INVOICE, tags });
    const file = `rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.email
  amount: $.total
tags:
  - billing    # the team that owns it
  - orders
  - "eu"       # quoted on purpose
`;
    const dir = repo({ "rules/invoice-on-order.yaml": file })();
    const hub = rulesHub({
      history: [
        {
          commit: "main@1d0e9aa",
          rules: stored([
            ...BEFORE.filter((r) => r["rule"] !== "invoice-on-order"),
            tagged(["billing", "orders", "eu"]),
          ]),
        },
      ],
      drafts: [{ rule: tagged(["billing", "invoices", "eu", "refunds"]) }],
    });
    const { exit } = await capture(["rules", "pull"], "json", {
      ...rulesInvocation({}),
      cwd: () => dir,
      fetch: () => scriptedHub(hub.routes).fetch,
      now: hub.now,
    });

    expect(exit).toBe(0);
    expect(readFileSync(join(dir, "rules/invoice-on-order.yaml"), "utf8")).toBe(
      file
        .replace("  - orders\n", "  - invoices\n")
        .replace(
          `  - "eu"       # quoted on purpose\n`,
          `  - "eu"       # quoted on purpose\n  - refunds\n`,
        ),
    );
  });
});
