// Audit entries for the Audit page's tests (ADR-0019 §2), one builder per
// action with the board's sample values.
import type { AuditEntry, AuditWebhook } from "@koopla/spec/types";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** An aud_ id whose last characters are n, so ids differ by seq. */
export function auditId(n: number): string {
  let tail = "";
  let v = n;
  for (let i = 0; i < 6; i++) {
    tail = (CROCKFORD[v % 32] ?? "0") + tail;
    v = Math.floor(v / 32);
  }
  return `aud_01KBXC3M8N9P0Q1R2S3T${tail}`;
}

const hex = (n: number) => n.toString(16).padStart(64, "0");

/** An entry with the hashes and ids filled from its seq. */
export function entry(
  seq: number,
  action: string,
  detail: AuditEntry["detail"],
  patch: Partial<AuditEntry> = {},
): AuditEntry {
  return {
    seq,
    id: auditId(seq),
    at: "2026-12-07T10:12:03.114Z",
    actor: "operator",
    token: "tok_9c1e4be27a10c9d3",
    app: null,
    apps: [],
    action,
    kind: action.split(".")[0] ?? action,
    detail,
    member: null,
    prev: hex(seq - 1),
    hash: `5e8848a1c0d2${hex(seq).slice(12)}`,
    ...patch,
  };
}

export const ruleApplied = (seq = 42, patch: Partial<AuditEntry> = {}) =>
  entry(
    seq,
    "rule.applied",
    {
      revision: 8,
      basedOn: 7,
      commit: "main@4f2a91c",
      added: ["notify-on-refund"],
      changed: ["invoice-on-order"],
      removed: [],
      unchanged: 10,
    },
    { apps: ["crm", "invoicer", "notes", "shop"], ...patch },
  );

export const ruleRolledBack = (seq = 43) =>
  entry(
    seq,
    "rule.rolled_back",
    {
      revision: 9,
      basedOn: 8,
      commit: "main@1b2c3d4",
      restores: 7,
      added: [],
      changed: ["invoice-on-order"],
      removed: ["notify-on-refund"],
      unchanged: 10,
    },
    { apps: ["crm", "shop"] },
  );

export const contractPublished = (
  seq = 44,
  detail: AuditEntry["detail"] = { version: "3.1.0", previous: "3.0.2" },
  patch: Partial<AuditEntry> = {},
) =>
  entry(seq, "contract.published", detail, {
    actor: "app",
    app: "budget",
    apps: ["budget"],
    token: "tok_5be27a10c9d3e865",
    ...patch,
  });

/** The hub pausing the board's two rules when budget v3.1.0 breaks them. */
export const rulePaused = (
  seq = 50,
  detail: AuditEntry["detail"] = {
    rules: ["expenses-to-budget", "invoice-to-budget"],
    cause: "contract",
    app: "budget",
    version: "3.1.0",
    against: "3.0.2",
  },
  patch: Partial<AuditEntry> = {},
) =>
  entry(seq, "rule.paused", detail, {
    actor: "hub",
    token: null,
    apps: ["budget", "expenses", "invoicer"],
    ...patch,
  });

export const ruleResumed = (
  seq = 51,
  detail: AuditEntry["detail"] = {
    rules: ["invoice-to-budget"],
    cause: "restored",
    released: 12,
  },
  patch: Partial<AuditEntry> = {},
) =>
  entry(seq, "rule.resumed", detail, {
    actor: "hub",
    token: null,
    apps: ["budget", "invoicer"],
    ...patch,
  });

export const rulePinned = (
  seq = 52,
  detail: AuditEntry["detail"] = {
    rule: "invoice-to-budget",
    app: "budget",
    version: "3.0.2",
    previous: null,
  },
) => entry(seq, "rule.pinned", detail, { apps: ["budget", "invoicer"] });

export const ruleUnpinned = (
  seq = 53,
  detail: AuditEntry["detail"] = {
    rule: "invoice-to-budget",
    app: "budget",
    version: "3.0.2",
    cause: "compatible",
  },
  patch: Partial<AuditEntry> = {},
) =>
  entry(seq, "rule.unpinned", detail, {
    actor: "hub",
    token: null,
    apps: ["budget", "invoicer"],
    ...patch,
  });

export const appPaired = (seq = 45) =>
  entry(
    seq,
    "app.paired",
    {
      code: "pc_01kbx8g7q0r5t2v4",
      token: "tok_5be27a10c9d3e865",
      scopes: ["actions:serve", "contracts:publish", "events:publish"],
    },
    {
      actor: "app",
      app: "scanner",
      apps: ["scanner"],
      token: "tok_5be27a10c9d3e865",
    },
  );

export const codeCreated = (seq = 46) =>
  entry(seq, "token.code_created", {
    code: "pc_01kbx8g7q0r5t2v4",
    scopes: ["actions:call", "events:publish"],
    expiresAt: "2026-12-07T10:22:03.114Z",
  });

/** A link code (ADR-0035 §4): link in place of scopes. */
export const linkCodeCreated = (seq = 46) =>
  entry(seq, "token.code_created", {
    code: "pc_01kbx8g7q0r5t2v5",
    link: "ada",
    expiresAt: "2026-12-07T10:22:03.114Z",
  });

/** link.created (ADR-0035 §12): the link is the actor, apps is empty. */
export const linkCreated = (seq = 60, replaced: string[] = []) =>
  entry(
    seq,
    "link.created",
    {
      link: "ada",
      code: "pc_01kbx8g7q0r5t2v5",
      token: "tok_7d2e4be27a10c9d3",
      prefix: "kpl_hub_3f9a",
      replaced,
    },
    { actor: "link", token: "tok_7d2e4be27a10c9d3" },
  );

/** link.revoked by the operator, or by the link itself (unlinking). */
export const linkRevoked = (seq = 61, by: "operator" | "link" = "operator") =>
  entry(
    seq,
    "link.revoked",
    { link: "ada", tokens: ["tok_7d2e4be27a10c9d3"] },
    {
      apps: ["ada-budget-sync", "ada-notes"],
      ...(by === "link" && {
        actor: "link",
        token: "tok_7d2e4be27a10c9d3",
      }),
    },
  );

export const tokenRevoked = (seq = 47) =>
  entry(
    seq,
    "token.revoked",
    { token: "tok_3f9a10c9d3e86512", prefix: "kpl_live_3f9a" },
    { apps: ["shop"] },
  );

export const operatorCreated = (
  seq = 1,
  reason: "first_start" | "reset" = "first_start",
  sessionsRevoked = 0,
) =>
  entry(
    seq,
    "token.operator_created",
    { token: "tok_5be27a10c9d3e865", reason, sessionsRevoked },
    { actor: "hub", token: null },
  );

export const webhookChanged = (
  seq: number,
  before: { enabled: boolean; url: string | null },
  after: { enabled: boolean; url: string | null },
) =>
  entry(seq, "settings.changed", { setting: "audit.webhook", before, after });

/** The webhook's settings, off and never set. */
export function webhook(patch: Partial<AuditWebhook> = {}): AuditWebhook {
  return {
    url: null,
    enabled: false,
    state: "off",
    sentSeq: 0,
    behind: 0,
    lastSentAt: null,
    failingSince: null,
    lastError: null,
    ...patch,
  };
}
