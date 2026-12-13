// Audit log fixtures for the e2e script (BORG-411 spec §13): the bodies a hub
// with this log would send. test/fixtures.test.ts checks each against
// hub-api.schema.json. All sample data is made up, after Audit.dc.html.
import { createHash } from "node:crypto";
import type {
  AuditEntry,
  AuditStats,
  AuditWebhook,
  Replay,
} from "@koopla/spec/types";

export interface AuditFixture {
  /** Newest first, by seq. */
  entries: AuditEntry[];
  stats: AuditStats;
  webhook: AuditWebhook;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ZERO = "0".repeat(64);

/**
 * The board's four breaking changes to budget v3.1.0, as contract.published
 * records its findings (ADR-0022 §9).
 */
export const BOARD_FINDINGS = [
  {
    at: "/actions/add_row/input",
    path: ["category"],
    code: "required_added",
    reason: "now required",
  },
  {
    at: "/actions/add_row/output",
    path: ["amount"],
    code: "type_changed",
    reason: "number → string",
  },
  {
    at: "/actions/add_row/output",
    path: ["currency"],
    code: "field_removed",
    reason: "removed",
  },
  {
    at: "/actions/sync_row/input",
    path: ["rowId"],
    code: "type_changed",
    reason: "string → integer",
  },
];

/** aud_ and a ULID of ms, its random part from n. */
function auditId(ms: number, n: number): string {
  let time = "";
  let t = ms;
  for (let i = 0; i < 10; i++) {
    time = (CROCKFORD[t % 32] ?? "0") + time;
    t = Math.floor(t / 32);
  }
  let rnd = "";
  let r = n * 7919 + 104_729;
  for (let i = 0; i < 16; i++) {
    rnd += CROCKFORD[r % 32] ?? "0";
    r = Math.floor(r / 3) + i * 31;
  }
  return `aud_${time}${rnd}`;
}

/** An entry before it is chained: what an action's writer gives. */
interface Draft {
  at: number;
  actor: AuditEntry["actor"];
  token?: string | null;
  app?: string | null;
  apps?: string[];
  action: string;
  detail: AuditEntry["detail"];
}

/** Chains drafts, oldest first, with real hashes (ADR-0019 §3). */
function chain(drafts: readonly Draft[]): AuditEntry[] {
  let prev = ZERO;
  const out: AuditEntry[] = [];
  drafts.forEach((d, i) => {
    const seq = i + 1;
    const e: AuditEntry = {
      seq,
      id: auditId(d.at, seq),
      at: new Date(d.at).toISOString(),
      actor: d.actor,
      token: d.actor === "hub" ? null : (d.token ?? OPERATOR),
      app: d.actor === "app" ? (d.app ?? null) : null,
      apps: d.apps ?? [],
      action: d.action,
      kind: d.action.split(".")[0] ?? d.action,
      detail: d.detail,
      member: null,
      prev,
      hash: "",
    };
    e.hash = createHash("sha256")
      .update(
        [
          "koopla-audit/1",
          prev,
          String(seq),
          e.id,
          e.at,
          e.actor,
          e.token ?? "",
          e.app ?? "",
          e.apps.join(" "),
          e.action,
          JSON.stringify(e.detail),
        ].join("\n"),
      )
      .digest("hex");
    prev = e.hash;
    out.push(e);
  });
  return out.reverse();
}

const OPERATOR = "tok_9c1e4be27a10c9d3";

/** Local midnight of the day that holds now, minus days. */
function midnight(now: number, daysBack = 0): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysBack);
  return d.getTime();
}

/** Today at hh:mm, kept just before now so it stays in the past. */
function today(now: number, minutesAgo: number): number {
  return Math.max(midnight(now) + MIN, now - minutesAgo * MIN);
}

const STATS: AuditStats = {
  since: "2026-12-07T00:00:00.000Z",
  total: 41,
  byActor: { operator: 23, member: 0, app: 11, hub: 7, link: 0 },
};

export const WEBHOOK_OFF: AuditWebhook = {
  url: null,
  enabled: false,
  state: "off",
  sentSeq: 0,
  behind: 0,
  lastSentAt: null,
  failingSince: null,
  lastError: null,
};

/** The webhook's states for §13's screenshots. */
export function webhooks(now: number): Record<string, AuditWebhook> {
  const on = {
    ...WEBHOOK_OFF,
    url: "https://logs.acme.io/koopla",
    enabled: true,
  };
  const failing = (lastError: AuditWebhook["lastError"]): AuditWebhook => ({
    ...on,
    state: "failing",
    sentSeq: 1201,
    behind: 3,
    lastSentAt: new Date(now - 20 * MIN).toISOString(),
    failingSince: new Date(now - 17 * MIN).toISOString(),
    lastError,
  });
  return {
    off: WEBHOOK_OFF,
    live: {
      ...on,
      state: "live",
      sentSeq: 1204,
      lastSentAt: new Date(now - 19 * MIN).toISOString(),
    },
    sending: {
      ...on,
      state: "live",
      sentSeq: 1201,
      behind: 3,
      lastSentAt: new Date(now - MIN).toISOString(),
    },
    "failing-unreachable": failing({ code: "unreachable" }),
    "failing-timeout": failing({ code: "timeout" }),
    "failing-http-status": failing({ code: "http_status", httpStatus: 503 }),
    "failing-url-not-allowed": failing({ code: "url_not_allowed" }),
  };
}

const SCOPES = ["actions:serve", "contracts:publish", "events:publish"];

/**
 * The board (Audit.dc.html): today, yesterday and an earlier day, with the
 * eight actions BORG-411 writes and two a later issue adds, which show
 * through the fallback sentence (spec §3.9).
 */
export function boardAudit(now: number): AuditFixture & { contract: string } {
  const yesterday = midnight(now, 1);
  const earlier = midnight(now, 3);
  const drafts: Draft[] = [
    {
      at: earlier + 12 * HOUR + 10 * MIN,
      actor: "hub",
      action: "token.operator_created",
      detail: {
        token: "tok_5be27a10c9d3e865",
        reason: "first_start",
        sessionsRevoked: 0,
      },
    },
    {
      at: yesterday + 14 * HOUR + 2 * MIN,
      actor: "operator",
      apps: ["shop"],
      action: "token.revoked",
      detail: { token: "tok_3f9a10c9d3e86512", prefix: "kpl_live_3f9a" },
    },
    {
      at: yesterday + 16 * HOUR + 40 * MIN,
      actor: "operator",
      apps: ["invoicer", "shop"],
      action: "rule.rolled_back",
      detail: {
        restores: 7,
        revision: 7,
        basedOn: 6,
        commit: "main@91c4f2a",
        added: [],
        changed: ["invoice-on-order"],
        removed: [],
        unchanged: 11,
      },
    },
    {
      at: yesterday + 17 * HOUR + 5 * MIN,
      actor: "operator",
      action: "settings.changed",
      detail: {
        setting: "audit.webhook",
        before: { enabled: false, url: null },
        after: { enabled: true, url: "https://logs.acme.io/…" },
      },
    },
    {
      at: today(now, 101),
      actor: "operator",
      action: "token.code_created",
      detail: {
        code: "pc_01kbx8g7q0r5t2v4",
        scopes: ["actions:call:budget", "events:publish"],
        expiresAt: new Date(today(now, 101) + 10 * MIN).toISOString(),
      },
    },
    {
      at: today(now, 100),
      actor: "app",
      app: "scanner",
      apps: ["scanner"],
      token: "tok_7a10c9d3e8655be2",
      action: "contract.published",
      detail: { version: "1.0.0", previous: null },
    },
    {
      at: today(now, 100),
      actor: "app",
      app: "scanner",
      apps: ["scanner"],
      token: "tok_7a10c9d3e8655be2",
      action: "app.paired",
      detail: {
        code: "pc_01kbx8g7q0r5t2v4",
        token: "tok_7a10c9d3e8655be2",
        scopes: SCOPES,
      },
    },
    {
      at: today(now, 69),
      actor: "operator",
      apps: ["crm", "invoicer", "notes", "shop"],
      action: "rule.applied",
      detail: {
        revision: 8,
        basedOn: 7,
        commit: "main@4f2a91c",
        added: [],
        changed: ["invoice-on-order", "notes-to-crm"],
        removed: [],
        unchanged: 10,
      },
    },
    {
      at: today(now, 23),
      actor: "operator",
      apps: ["budget"],
      action: "replay.started",
      detail: replayDetail(BOARD_REPLAY, { "budget.add_row": 3 }),
    },
    {
      at: today(now, 1),
      actor: "app",
      app: "budget",
      apps: ["budget"],
      token: "tok_c9d3e8655be27a10",
      action: "contract.published",
      detail: {
        version: "3.1.0",
        previous: "3.0.2",
        breaking: 4,
        findings: BOARD_FINDINGS,
      },
    },
    {
      at: today(now, 0),
      actor: "hub",
      apps: ["budget", "expenses", "invoicer"],
      action: "rule.paused",
      detail: {
        rules: ["expenses-to-budget", "invoice-to-budget"],
        cause: "contract",
        app: "budget",
        version: "3.1.0",
        against: "3.0.2",
      },
    },
  ];
  const entries = chain(drafts);
  const contract = entries.find(
    (e) => e.action === "contract.published" && e.app === "budget",
  );
  return {
    entries,
    stats: STATS,
    webhook: WEBHOOK_OFF,
    contract: contract?.id ?? "",
  };
}

/** The board's replay: its 3 calls to budget.add_row failed again. */
export const BOARD_REPLAY = "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S";

/** A replay.started detail (ADR-0024 §6). */
function replayDetail(
  replay: string,
  actions: Record<string, number>,
  patch: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    replay,
    against: "original",
    select: { app: "budget" },
    count: Object.values(actions).reduce((a, b) => a + b, 0),
    skipped: 0,
    actions,
    ...patch,
  };
}

/** A replay as GET /api/v1/replays/{id} answers it. */
function replayOf(
  id: string,
  at: number,
  count: number,
  progress: Partial<Replay["progress"]>,
  failures: Replay["failures"] = [],
  against: Replay["against"] = "original",
): Replay {
  return {
    id,
    at: new Date(at).toISOString(),
    actor: "operator",
    token: OPERATOR,
    against,
    select: { app: "budget" },
    count,
    progress: {
      pending: 0,
      sending: 0,
      delivered: 0,
      failed: 0,
      untracked: 0,
      ...progress,
    },
    failures,
  };
}

/** A call that failed again, as a replay lists it. */
function failedAgain(
  n: number,
  at: number,
  outcome: "output_invalid" | "timeout",
): Replay["failures"][number] {
  return {
    call: `call_${n.toString(16).padStart(32, "0")}`,
    event: `evt_01KC2D${String(n).padStart(20, "0")}`,
    app: "budget",
    action: "add_row",
    reason: "not_retryable",
    last: {
      attempt: 2,
      startedAt: new Date(at + 2_000).toISOString(),
      durationMs: outcome === "timeout" ? 10_000 : 38,
      outcome,
    },
  };
}

/** The replays the board's entry and replayAudit's entries name, by id. */
export function auditReplays(now: number): Record<string, Replay> {
  const at = now - 30 * MIN;
  const id = (n: number) =>
    `rpl_01KC2D4F6H8J0K2M4N6P8Q${String(n).padStart(4, "0")}`;
  return {
    [BOARD_REPLAY]: replayOf(BOARD_REPLAY, today(now, 23), 3, { failed: 3 }, [
      failedAgain(1, at, "output_invalid"),
      failedAgain(2, at, "output_invalid"),
      failedAgain(3, at, "output_invalid"),
    ]),
    [id(1)]: replayOf(id(1), at, 3, { delivered: 3 }),
    [id(2)]: replayOf(
      id(2),
      at,
      12,
      { delivered: 9, failed: 2, untracked: 1 },
      [failedAgain(4, at, "output_invalid"), failedAgain(5, at, "timeout")],
      "current",
    ),
    [id(3)]: replayOf(id(3), at, 3, { delivered: 2, pending: 1 }),
  };
}

/**
 * The replay.started entries (spec §3.14, §13): one action, three actions,
 * with the current rules, and the results they read: delivered, mixed and
 * running. The board's entry reads failed again.
 */
export function replayAudit(now: number): AuditFixture {
  const id = (n: number) =>
    `rpl_01KC2D4F6H8J0K2M4N6P8Q${String(n).padStart(4, "0")}`;
  const entries = chain([
    {
      at: now - 40 * MIN,
      actor: "operator",
      apps: ["budget"],
      action: "replay.started",
      detail: replayDetail(id(3), { "budget.add_row": 3 }),
    },
    {
      at: now - 30 * MIN,
      actor: "operator",
      apps: ["budget", "crm", "mailer"],
      action: "replay.started",
      detail: replayDetail(
        id(2),
        {
          "budget.add_row": 7,
          "mailer.send_receipt": 3,
          "crm.log_activity": 2,
        },
        { against: "current", select: {}, skipped: 1 },
      ),
    },
    {
      at: now - 20 * MIN,
      actor: "operator",
      apps: ["budget"],
      action: "replay.started",
      detail: replayDetail(
        id(1),
        { "budget.add_row": 3 },
        {
          select: {
            app: "budget",
            rule: "invoice-to-budget",
            since: new Date(now - 2 * HOUR).toISOString(),
            until: new Date(now - HOUR).toISOString(),
          },
        },
      ),
    },
    {
      at: now - 10 * MIN,
      actor: "operator",
      apps: ["budget"],
      action: "replay.started",
      detail: replayDetail(BOARD_REPLAY, { "budget.add_row": 3 }),
    },
  ]);
  return { entries, stats: STATS, webhook: WEBHOOK_OFF };
}

/** A 63-character app id (spec §13). */
export const LONG_AUDIT_APP = `field-notes-${"x".repeat(51)}`;

/**
 * Long and odd data (spec §3.10, §13): a 63-character app id, a rule apply
 * with 40 removed rules, and a detail that can't be read.
 */
export function longAudit(now: number): AuditFixture {
  const removed = Array.from(
    { length: 40 },
    (_, i) => `old-weekly-digest-${String(i + 1).padStart(2, "0")}`,
  );
  const entries = chain([
    {
      at: now - 30 * MIN,
      actor: "app",
      app: LONG_AUDIT_APP,
      apps: [LONG_AUDIT_APP],
      token: "tok_0a1b2c3d4e5f6a7b",
      action: "contract.published",
      detail: { version: "12.40.3", previous: "12.40.2" },
    },
    {
      at: now - 20 * MIN,
      actor: "operator",
      apps: ["crm", "shop"],
      action: "rule.applied",
      detail: {
        revision: 9,
        basedOn: 8,
        commit: "release/2026-12-quarterly-cleanup@0f3c2a9e1b7d",
        added: [],
        changed: [],
        removed,
        unchanged: 0,
      },
    },
    {
      at: now - 10 * MIN,
      actor: "operator",
      apps: ["shop"],
      action: "token.revoked",
      detail: { token: "tok_3f9a10c9d3e86512", prefix: "kpl_live_3f9a" },
    },
  ]);
  // The newest entry's detail no longer parses: the hub sends null.
  const unread = entries[0];
  if (unread) unread.detail = null;
  return { entries, stats: STATS, webhook: WEBHOOK_OFF };
}

/** A link's token on the team hub (ADR-0035 §4). */
const LINK_TOKEN = "tok_7d2e4be27a10c9d3";

/**
 * Links to local hubs (spec §3.5, §3.15 to §3.17): a link code, a first
 * link and its replacement, ada's app publishing through the link, and a
 * revoke by the link itself and by the operator. Oldest first.
 */
export function linkAudit(now: number): AuditFixture {
  const entries = chain([
    {
      at: now - 60 * MIN,
      actor: "operator",
      action: "token.code_created",
      detail: {
        code: "pc_01kbx8g7q0r5t2v5",
        link: "ada",
        expiresAt: new Date(now - 50 * MIN).toISOString(),
      },
    },
    {
      at: now - 58 * MIN,
      actor: "link",
      token: LINK_TOKEN,
      action: "link.created",
      detail: {
        link: "ada",
        code: "pc_01kbx8g7q0r5t2v5",
        token: LINK_TOKEN,
        prefix: "kpl_hub_3f9a",
        replaced: [],
      },
    },
    {
      at: now - 57 * MIN,
      actor: "app",
      app: "ada-notes",
      apps: ["ada-notes"],
      token: LINK_TOKEN,
      action: "contract.published",
      detail: { version: "0.3.0", previous: null },
    },
    {
      at: now - 40 * MIN,
      actor: "link",
      token: LINK_TOKEN,
      apps: ["ada-budget-sync", "ada-notes"],
      action: "link.revoked",
      detail: { link: "ada", tokens: [LINK_TOKEN] },
    },
    {
      at: now - 20 * MIN,
      actor: "link",
      token: "tok_8e3f4be27a10c9d4",
      action: "link.created",
      detail: {
        link: "ada",
        code: "pc_01kbx8g7q0r5t2v6",
        token: "tok_8e3f4be27a10c9d4",
        prefix: "kpl_hub_81c2",
        replaced: [LINK_TOKEN],
      },
    },
    {
      at: now - 10 * MIN,
      actor: "operator",
      apps: ["ada-budget-sync", "ada-notes"],
      action: "link.revoked",
      detail: { link: "ada", tokens: ["tok_8e3f4be27a10c9d4"] },
    },
  ]);
  return { entries, stats: STATS, webhook: WEBHOOK_OFF };
}

/** A hub with no entries yet. */
export function emptyAudit(): AuditFixture {
  return {
    entries: [],
    stats: {
      ...STATS,
      total: 0,
      byActor: { operator: 0, member: 0, app: 0, hub: 0, link: 0 },
    },
    webhook: WEBHOOK_OFF,
  };
}

/** The hub's filter (ADR-0019 §6), for both fakes of GET /api/v1/audit. */
export function auditMatches(e: AuditEntry, p: URLSearchParams): boolean {
  const actor = p.get("actor");
  const kind = p.get("kind");
  const app = p.get("app");
  const q = p.get("q");
  if (actor !== null && !actor.split(",").includes(e.actor)) return false;
  if (kind !== null && !kind.split(",").includes(e.kind)) return false;
  if (app !== null && !e.apps.includes(app)) return false;
  if (q !== null) {
    const text = [e.action, ...e.apps, JSON.stringify(e.detail)]
      .join(" ")
      .toLowerCase();
    if (!text.includes(q.toLowerCase()) && e.id !== q && e.token !== q)
      return false;
  }
  return true;
}
