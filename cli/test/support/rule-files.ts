// The rule sets of the rules commands' tests: the artboard's 14 rules before
// and after the apply, a rules folder made from them, git's answers, and an
// Invocation that pairs a fresh scripted hub with its clock.
import { stringify } from "yaml";
import { apply } from "../../src/commands/rules/apply.js";
import { pull } from "../../src/commands/rules/pull.js";
import { rollback } from "../../src/commands/rules/rollback.js";
import type { ExecResult } from "../../src/router/index.js";
import { tempDir, write } from "./apps.js";
import type { Invocation } from "./modes.js";
import {
  OPERATOR_TOKEN,
  rulesFetch,
  rulesHub,
  type Doc,
  type RulesHub,
  type RulesHubOptions,
  type Stored,
} from "./rules-hub.js";

export function rule(
  id: string,
  on: string,
  call: string,
  map: Readonly<Record<string, string>> = {},
  more: Doc = {},
): Doc {
  return { rule: id, on, call, map, ...more };
}

/** Ten rules every set has, across eight apps with the board's four. */
export const UNCHANGED: readonly Doc[] = [
  rule("bill-on-paid", "shop.order.paid", "billing.record_payment", {
    amount: "$.total",
  }),
  rule("crm-on-signup", "shop.customer.created", "crm.add_contact", {
    email: "$.email",
  }),
  rule("invoice-on-refund", "shop.refund.created", "invoicer.credit_note", {
    order: "$.order",
  }),
  rule("mail-on-shipped", "warehouse.shipment.sent", "mailer.send_email", {
    to: "$.email",
  }),
  rule("notes-on-refund", "shop.refund.created", "notes.add_note", {
    text: "$.reason",
  }),
  rule("refund-on-return", "warehouse.return.received", "shop.refund_order", {
    order: "$.order",
  }),
  rule("restock-on-refund", "shop.refund.created", "warehouse.restock", {
    order: "$.order",
  }),
  rule("ship-on-paid", "shop.order.paid", "warehouse.create_shipment", {
    order: "$.id",
  }),
  rule("slack-on-paid", "shop.order.paid", "slack.post_message", {
    text: "$.summary",
  }),
  rule("slack-on-shipped", "warehouse.shipment.sent", "slack.post_message", {
    text: "$.summary",
  }),
];

export const INVOICE = rule(
  "invoice-on-order",
  "shop.order.paid",
  "invoicer.create_invoice",
  { billTo: "$.customer.email", amount: "$.total" },
);
export const INVOICE_LINES = rule(
  "invoice-on-order",
  "shop.order.paid",
  "invoicer.create_invoice",
  {
    billTo: "$.customer.email",
    amount: "$.total",
    lines: "items.{ 'sku': sku, 'qty': qty }",
  },
);
export const NOTES = rule(
  "notes-to-crm",
  "notes.note.created",
  "crm.add_notes",
  { text: "$.body" },
  { retry: { attempts: 3 } },
);
export const NOTES_FIVE = { ...NOTES, retry: { attempts: 5 } };
export const DIGEST = rule(
  "old-weekly-digest",
  "shop.week.closed",
  "mailer.send_digest",
  { week: "$.week" },
);
export const REFUND = rule(
  "notify-on-refund",
  "shop.refund.created",
  "mailer.send_email",
  { to: "$.customer.email" },
);

/** The set active before the board's apply, revision 1. */
export const BEFORE: readonly Doc[] = [...UNCHANGED, INVOICE, NOTES, DIGEST];
/** The board's rules/ folder. */
export const AFTER: readonly Doc[] = [
  ...UNCHANGED,
  INVOICE_LINES,
  NOTES_FIVE,
  REFUND,
];

/** Each rule at rules/<id>.yaml. */
export function stored(rules: readonly Doc[], folder = "rules"): Stored[] {
  return rules.map((r) => ({
    source: `${folder}/${String(r["rule"])}.yaml`,
    rule: r,
  }));
}

/** A rule document as YAML. */
export function yaml(doc: Doc): string {
  return stringify(doc, { version: "1.2" });
}

/** A fresh working folder: rules/<id>.yaml for each rule, and other files. */
export function project(
  rules: readonly Doc[] = AFTER,
  files: Readonly<Record<string, string>> = {},
): () => string {
  return () => {
    const dir = tempDir();
    write(dir, "rules/.keep", "");
    for (const r of rules)
      write(dir, `rules/${String(r["rule"])}.yaml`, yaml(r));
    for (const [path, text] of Object.entries(files)) write(dir, path, text);
    return dir;
  };
}

export type Git = "clean" | "dirty" | "detached" | "none";

/** git's answers, with the folder's root as the repository's. */
export function git(
  state: Git,
  branch = "main",
): (cwd: string) => (command: string, args: readonly string[]) => ExecResult {
  return (cwd) => (command, args) => {
    const ok = (output: string): ExecResult => ({ exitCode: 0, output });
    if (command !== "git" || state === "none")
      return { exitCode: 128, output: "fatal: not a git repository" };
    switch (args.slice(0, 2).join(" ")) {
      case "rev-parse --show-toplevel":
        return ok(`${cwd}\n`);
      case "rev-parse --short=7":
        return ok("4f2a91c\n");
      case "symbolic-ref --quiet":
        return state === "detached"
          ? { exitCode: 1, output: "" }
          : ok(`${branch}\n`);
      case "status --porcelain":
        return ok(state === "dirty" ? " M rules/notes-to-crm.yaml\n" : "");
    }
    return { exitCode: 1, output: "" };
  };
}

export interface RulesState {
  readonly hub?: RulesHubOptions;
  readonly project?: () => string;
  readonly git?: Git;
  readonly branch?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly answers?: readonly string[];
  readonly columns?: number;
}

/** npx, as the board runs it, and the operator token in the environment. */
export const ENV = {
  npm_command: "exec",
  KOOPLA_OPERATOR_TOKEN: OPERATOR_TOKEN,
};

/**
 * An Invocation of a rules command: a fresh folder, hub and clock for each
 * mode. The hub is made when fetch() is, and the clock reads that hub.
 */
export function rulesInvocation(s: RulesState): Invocation {
  let hub: RulesHub | undefined;
  let cwd = "";
  const gitFor = git(s.git ?? "clean", s.branch);
  return {
    commands: [apply, rollback, pull],
    env: s.env ?? ENV,
    cwd: () => {
      cwd = (s.project ?? project())();
      return cwd;
    },
    exec: (command, args) => gitFor(cwd)(command, args),
    fetch: () => {
      hub = rulesHub(s.hub);
      return rulesFetch(hub);
    },
    now: () => hub?.now() ?? 0,
    ...(s.answers === undefined ? {} : { answers: s.answers }),
    ...(s.columns === undefined ? {} : { columns: s.columns }),
  };
}
