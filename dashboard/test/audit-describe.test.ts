// The Audit page's words (spec §3): each action's sentence and Details,
// the shared lines, and what missing or broken data shows.
import type { AuditEntry, Replay } from "@koopla/spec/types";
import { describe as group, expect, it } from "vitest";
import {
  actorName,
  describe,
  failedLines,
  initials,
  replayResult,
  type DetailLine,
  type Part,
} from "../src/pages/audit/describe.js";
import { auditSearch } from "../src/pages/audit/search.js";
import { initials as memberInitials } from "../src/ui/initials.js";
import {
  appPaired,
  codeCreated,
  contractPublished,
  entry,
  linkCodeCreated,
  linkCreated,
  linkRevoked,
  operatorCreated,
  ruleApplied,
  rulePaused,
  rulePinned,
  ruleResumed,
  ruleRolledBack,
  ruleUnpinned,
  tokenRevoked,
  webhookChanged,
} from "./audit-data.js";
import { BOARD_FINDINGS } from "../e2e/audit-fixtures.js";

const text = (parts: readonly Part[]) => parts.map((p) => p.text).join("");
const sentence = (e: AuditEntry) => {
  const d = describe(e);
  const label = d.actorLabel === undefined ? "" : `${d.actorLabel} `;
  return `${label}${d.actor} ${text(d.sentence)}`;
};
/** Each line as "key value"; apps and hash lines in their own words. */
const lines = (e: AuditEntry) =>
  describe(e).details.map((l: DetailLine) => {
    if (l.kind === "apps") return `apps ${l.apps.join("  ")}`;
    if (l.kind === "hash") return `hash ${l.hash.slice(0, 12)}…`;
    if (l.kind === "replay") return `result (live ${l.replay})`;
    return `${l.key} ${text(l.parts)}${l.danger ? " (danger)" : ""}`;
  });

group("rule.applied (§3.1)", () => {
  it("counts every change and names the commit", () => {
    expect(sentence(ruleApplied())).toBe(
      "Operator deployed 2 rule changes from main@4f2a91c",
    );
    expect(lines(ruleApplied())).toEqual([
      "added notify-on-refund",
      "changed invoice-on-order",
      "unchanged 10 rules",
      "revision 8, based on 7",
      "commit main@4f2a91c",
      "apps crm  invoicer  notes  shop",
      "credential tok_9c1e4be27a10c9d3",
      `entry #42 · ${ruleApplied().id}`,
      "hash 5e8848a1c0d2…",
    ]);
  });

  it("says 1 rule change, and leaves out a missing commit", () => {
    const e = entry(5, "rule.applied", {
      added: [],
      changed: ["a"],
      removed: [],
    });
    expect(sentence(e)).toBe("Operator deployed 1 rule change");
  });

  it("drops the count when a list is missing or the wrong type", () => {
    const e = entry(5, "rule.applied", { added: "x", commit: 7 });
    expect(sentence(e)).toBe("Operator deployed rule changes");
  });

  it("puts ids in their own parts, set in <bdi>", () => {
    const parts = describe(ruleApplied()).sentence;
    expect(parts.find((p) => p.text === "main@4f2a91c")?.id).toBe(true);
  });
});

it("rule.rolled_back (§3.2) names the revision it restores first", () => {
  expect(sentence(ruleRolledBack())).toBe(
    "Operator rolled back the rules to revision 7",
  );
  expect(lines(ruleRolledBack()).slice(0, 3)).toEqual([
    "restores revision 7",
    "changed invoice-on-order",
    "removed notify-on-refund",
  ]);
});

group("contract.published (§3.3)", () => {
  it("an app's later version", () => {
    expect(sentence(contractPublished())).toBe(
      "budget published contract v3.1.0",
    );
    expect(lines(contractPublished())[0]).toBe("from v3.0.2");
    expect(describe(contractPublished()).tone).toBe("default");
  });

  it("an app's first", () => {
    const e = contractPublished(
      2,
      { version: "1.0.0", previous: null },
      { app: "scanner", apps: ["scanner"] },
    );
    expect(sentence(e)).toBe("scanner published its first contract, v1.0.0");
    expect(lines(e)[0]).toBe("from none, its first contract");
  });

  it("the operator, for an app", () => {
    const e = contractPublished(
      3,
      { version: "3.1.0", previous: "3.0.2" },
      { actor: "operator", app: null, token: "tok_9c1e4be27a10c9d3" },
    );
    expect(sentence(e)).toBe("Operator published contract v3.1.0 for budget");
  });

  it("with breaking changes is danger, one line per finding (ADR-0022 §9)", () => {
    const e = contractPublished(4, {
      version: "3.1.0",
      previous: "3.0.2",
      breaking: 4,
      findings: BOARD_FINDINGS,
    });
    expect(sentence(e)).toBe(
      "budget published contract v3.1.0 with 4 breaking changes",
    );
    expect(describe(e).tone).toBe("danger");
    expect(lines(e).slice(1, 5)).toEqual([
      "breaking add_row › input.category  now required (danger)",
      "breaking add_row › output.amount  number → string (danger)",
      "breaking add_row › output.currency  removed (danger)",
      "breaking sync_row › input.rowId  string → integer (danger)",
    ]);
  });

  it("says 1 breaking change, a whole action, an event and an escaped pointer", () => {
    const e = contractPublished(6, {
      version: "4.0.0",
      previous: "3.1.0",
      breaking: 1,
      findings: [
        {
          at: "/actions/sync_row",
          path: [],
          code: "action_removed",
          reason: "removed",
        },
      ],
    });
    expect(sentence(e)).toBe(
      "budget published contract v4.0.0 with 1 breaking change",
    );
    expect(lines(e)[1]).toBe("breaking sync_row  removed (danger)");
    const event = contractPublished(7, {
      version: "2.0.0",
      previous: "1.0.0",
      breaking: 1,
      findings: [
        {
          at: "/events/a~1b/payload",
          path: ["customer", "email"],
          code: "field_removed",
          reason: "removed",
        },
      ],
    });
    expect(lines(event)[1]).toBe(
      "breaking a/b › payload.customer.email  removed (danger)",
    );
  });

  it("counts the breaking changes past the first 20 it keeps", () => {
    const findings = Array.from({ length: 20 }, (_, i) => ({
      at: "/actions/add_row/input",
      path: [`f${String(i).padStart(2, "0")}`],
      code: "field_removed",
      reason: "removed",
    }));
    const e = contractPublished(8, {
      version: "4.0.0",
      previous: "3.1.0",
      breaking: 1204,
      findings,
    });
    expect(sentence(e)).toBe(
      "budget published contract v4.0.0 with 1,204 breaking changes",
    );
    expect(lines(e)[21]).toBe("breaking and 1,184 more (danger)");
  });

  it("skips a finding it can't read, and no breaking changes is default", () => {
    const e = contractPublished(9, {
      version: "3.1.1",
      previous: "3.1.0",
      breaking: 0,
      findings: [{ at: 7 }, "x", null],
    });
    expect(sentence(e)).toBe("budget published contract v3.1.1");
    expect(describe(e).tone).toBe("default");
    expect(lines(e)[1]).toBe("apps budget");
  });

  it("without a version, says a contract", () => {
    expect(sentence(contractPublished(5, {}))).toBe(
      "budget published a contract",
    );
  });
});

group("rule.paused (§3.14)", () => {
  it("the hub pausing two rules, as on the board", () => {
    expect(sentence(rulePaused())).toBe(
      "Hub paused rules expenses-to-budget and invoice-to-budget automatically",
    );
    expect(describe(rulePaused()).tone).toBe("danger");
    expect(lines(rulePaused()).slice(0, 4)).toEqual([
      "rules expenses-to-budget",
      "rules invoice-to-budget",
      "reason budget contract v3.1.0 breaks them (danger)",
      "resume when the contract passes, or pin to v3.0.2",
    ]);
  });

  it("one rule, and three, are named; more are counted", () => {
    const one = rulePaused(54, {
      rules: ["invoice-to-budget"],
      cause: "contract",
      app: "budget",
      version: "3.1.0",
      against: "3.0.2",
    });
    expect(sentence(one)).toBe(
      "Hub paused rule invoice-to-budget automatically",
    );
    expect(lines(one)[1]).toBe(
      "reason budget contract v3.1.0 breaks it (danger)",
    );
    const three = rulePaused(55, {
      rules: ["a", "b", "c"],
      cause: "contract",
      app: "budget",
      version: "3.1.0",
      against: "3.0.2",
    });
    expect(sentence(three)).toBe("Hub paused rules a, b and c automatically");
    const many = Array.from({ length: 40 }, (_, i) => `rule-${String(i)}`);
    const lots = rulePaused(56, {
      rules: many,
      cause: "contract",
      app: "budget",
      version: "3.1.0",
      against: "3.0.2",
    });
    expect(sentence(lots)).toBe("Hub paused 40 rules automatically");
    expect(lines(lots).filter((l) => l.startsWith("rules "))).toHaveLength(40);
  });

  it("by hand is the operator's, and default", () => {
    const e = rulePaused(
      57,
      { rules: ["low-stock-reminder"], cause: "manual" },
      { actor: "operator", token: "tok_9c1e4be27a10c9d3", apps: ["stock"] },
    );
    expect(sentence(e)).toBe("Operator paused rule low-stock-reminder");
    expect(describe(e).tone).toBe("default");
    expect(lines(e)[0]).toBe("rules low-stock-reminder");
    expect(lines(e)[1]).toBe("apps stock");
  });

  it("an unpin that pauses again is the operator's, not automatic", () => {
    const e = rulePaused(58, undefined, {
      actor: "operator",
      token: "tok_9c1e4be27a10c9d3",
    });
    expect(sentence(e)).toBe(
      "Operator paused rules expenses-to-budget and invoice-to-budget",
    );
  });
});

group("rule.resumed (§3.12)", () => {
  it("restored by the app, releasing its queued calls", () => {
    expect(sentence(ruleResumed())).toBe(
      "Hub resumed rule invoice-to-budget, releasing 12 queued calls",
    );
    expect(describe(ruleResumed()).tone).toBe("default");
    expect(lines(ruleResumed()).slice(0, 3)).toEqual([
      "rules invoice-to-budget",
      "reason its app's new version works with it again",
      "released 12 queued calls",
    ]);
  });

  it.each([
    ["changed", "the rule changed in a deploy"],
    ["pinned", "pinned to a version it works with"],
    ["manual", "resumed by hand"],
  ])("says why for %s", (cause, reason) => {
    const e = ruleResumed(
      59,
      { rules: ["a", "b"], cause, released: 0 },
      { actor: "operator", token: "tok_9c1e4be27a10c9d3" },
    );
    expect(sentence(e)).toBe("Operator resumed rules a and b");
    expect(lines(e).slice(2, 4)).toEqual([
      `reason ${reason}`,
      "released no queued calls",
    ]);
  });

  it("says 1 queued call", () => {
    const e = ruleResumed(60, {
      rules: ["a"],
      cause: "restored",
      released: 1,
    });
    expect(sentence(e)).toBe("Hub resumed rule a, releasing 1 queued call");
  });
});

group("rule.pinned and rule.unpinned (§3.13)", () => {
  it("pins a rule to an app's version", () => {
    expect(sentence(rulePinned())).toBe(
      "Operator pinned rule invoice-to-budget to budget v3.0.2",
    );
    expect(lines(rulePinned())[0]).toBe("pin none → v3.0.2");
    const moved = rulePinned(61, {
      rule: "invoice-to-budget",
      app: "budget",
      version: "3.0.2",
      previous: "3.0.1",
    });
    expect(lines(moved)[0]).toBe("pin v3.0.1 → v3.0.2");
  });

  it("the value after the arrow is the accent", () => {
    const pin = describe(rulePinned()).details[0];
    expect(pin?.kind === "text" && pin.parts.at(-1)?.tone).toBe("accent");
  });

  it.each([
    ["deleted", "unpinned by hand"],
    ["compatible", "its app's current version works with it"],
    ["changed", "the rule changed in a deploy"],
    ["removed", "the rule was removed in a deploy"],
  ])("unpins and says why for %s", (cause, reason) => {
    const e = ruleUnpinned(62, {
      rule: "invoice-to-budget",
      app: "budget",
      version: "3.0.2",
      cause,
    });
    expect(sentence(e)).toBe(
      "Hub unpinned rule invoice-to-budget from budget v3.0.2",
    );
    expect(lines(e).slice(0, 2)).toEqual([
      "pin v3.0.2 → none",
      `reason ${reason}`,
    ]);
  });

  it("leaves out an unknown cause, even a prototype's key", () => {
    const e = ruleUnpinned(63, {
      rule: "a",
      app: "budget",
      version: "3.0.2",
      cause: "constructor",
    });
    expect(lines(e)[1]).toBe("apps budget  invoicer");
  });
});

it("app.paired (§3.4) shows the token, scopes and code, not the credential twice", () => {
  expect(sentence(appPaired())).toBe("scanner paired with the hub");
  expect(lines(appPaired()).slice(0, 4)).toEqual([
    "token tok_5be27a10c9d3e865",
    "scopes actions:serve  contracts:publish  events:publish",
    "code pc_01kbx8g7q0r5t2v4",
    "apps scanner",
  ]);
  expect(lines(appPaired()).some((l) => l.startsWith("credential"))).toBe(
    false,
  );
});

it("token.code_created (§3.5) gives the code's minutes", () => {
  expect(sentence(codeCreated())).toBe(
    "Operator created a one-time pairing code",
  );
  expect(lines(codeCreated()).slice(0, 3)).toEqual([
    "code pc_01kbx8g7q0r5t2v4",
    "scopes actions:call  events:publish",
    "expiry 10 minutes, single use",
  ]);
});

it("token.code_created (§3.5) for a link code names the link, first", () => {
  expect(sentence(linkCodeCreated())).toBe(
    "Operator created a one-time link code for ada",
  );
  expect(lines(linkCodeCreated()).slice(0, 3)).toEqual([
    "link ada",
    "code pc_01kbx8g7q0r5t2v5",
    "expiry 10 minutes, single use",
  ]);
});

group("link.created (§3.15)", () => {
  it("a first link, with the link as the actor", () => {
    const d = describe(linkCreated());
    expect(d.actor).toBe("ada");
    expect(d.actorLabel).toBe("Link");
    expect(sentence(linkCreated())).toBe("Link ada linked a local hub");
    expect(d.tone).toBe("default");
    expect(lines(linkCreated())).toEqual([
      "token tok_7d2e4be27a10c9d3",
      "prefix kpl_hub_3f9a…",
      "code pc_01kbx8g7q0r5t2v5",
      `entry #60 · ${linkCreated().id}`,
      "hash 5e8848a1c0d2…",
    ]);
  });

  it("replacing the one linked before, one token per line", () => {
    const e = linkCreated(62, ["tok_1111111111111111", "tok_2222222222222222"]);
    expect(sentence(e)).toBe(
      "Link ada linked a local hub, replacing the one linked before",
    );
    expect(lines(e).slice(3, 5)).toEqual([
      "replaced tok_1111111111111111",
      "replaced tok_2222222222222222",
    ]);
  });
});

group("link.revoked (§3.16)", () => {
  it("by the operator", () => {
    expect(sentence(linkRevoked())).toBe("Operator revoked the link ada");
    expect(describe(linkRevoked()).actorLabel).toBeUndefined();
    expect(lines(linkRevoked()).slice(0, 2)).toEqual([
      "tokens tok_7d2e4be27a10c9d3",
      "apps ada-budget-sync  ada-notes",
    ]);
  });

  it("by the link itself, unlinking", () => {
    const e = linkRevoked(63, "link");
    expect(describe(e).actorLabel).toBe("Link");
    expect(sentence(e)).toBe("Link ada unlinked its local hub");
    expect(describe(e).tone).toBe("default");
  });

  it("without a link name", () => {
    expect(sentence(entry(64, "link.revoked", {}))).toBe(
      "Operator revoked a link",
    );
    const e = entry(65, "link.created", {}, { actor: "link" });
    expect(describe(e).actorLabel).toBeUndefined();
    expect(sentence(e)).toBe("A link linked a local hub");
  });
});

it("a link's app acting is that app (§3.17)", () => {
  const e = contractPublished(
    66,
    { version: "0.3.0", previous: null },
    {
      app: "ada-notes",
      apps: ["ada-notes"],
      token: "tok_7d2e4be27a10c9d3",
    },
  );
  expect(sentence(e)).toBe("ada-notes published its first contract, v0.3.0");
  expect(describe(e).actorLabel).toBeUndefined();
  expect(lines(e)).toContain("credential tok_7d2e4be27a10c9d3");
});

group("token.revoked (§3.6)", () => {
  it("names the prefix and its app", () => {
    expect(sentence(tokenRevoked())).toBe(
      "Operator revoked the token kpl_live_3f9a… for shop",
    );
    expect(lines(tokenRevoked()).slice(0, 2)).toEqual([
      "token tok_3f9a10c9d3e86512",
      "prefix kpl_live_3f9a",
    ]);
  });

  it("without an app, or a prefix", () => {
    expect(
      sentence(
        entry(9, "token.revoked", { token: "t", prefix: "kpl_live_3f9a" }),
      ),
    ).toBe("Operator revoked the token kpl_live_3f9a…");
    expect(sentence(entry(9, "token.revoked", {}))).toBe(
      "Operator revoked a token",
    );
  });
});

group("token.operator_created (§3.7)", () => {
  it("on the first start", () => {
    expect(sentence(operatorCreated())).toBe(
      "Hub created the operator token on its first start",
    );
    expect(lines(operatorCreated())).toEqual([
      "token tok_5be27a10c9d3e865",
      "reason first start",
      `entry #1 · ${operatorCreated().id}`,
      "hash 5e8848a1c0d2…",
    ]);
  });

  it("a reset, with and without sessions", () => {
    expect(sentence(operatorCreated(2, "reset", 3))).toBe(
      "Hub reset the operator token and signed out 3 sessions",
    );
    expect(sentence(operatorCreated(2, "reset", 1))).toBe(
      "Hub reset the operator token and signed out 1 session",
    );
    expect(sentence(operatorCreated(2, "reset", 0))).toBe(
      "Hub reset the operator token",
    );
    expect(lines(operatorCreated(2, "reset", 3)).slice(1, 3)).toEqual([
      "reason reset with --reset-operator-token on the hub's machine",
      "sessions 3 signed out",
    ]);
    expect(describe(operatorCreated(2, "reset", 3)).tone).toBe("default");
  });
});

group("settings.changed (§3.8)", () => {
  const acme = "https://logs.acme.io/…";
  const example = "https://logs.example.org/…";
  it("turned on, the first time", () => {
    const e = webhookChanged(
      10,
      { enabled: false, url: null },
      { enabled: true, url: acme },
    );
    expect(sentence(e)).toBe(
      `Operator started streaming the audit log to ${acme}`,
    );
    expect(lines(e).slice(0, 2)).toEqual([
      "webhook off → on",
      `endpoint none → ${acme}`,
    ]);
    const after = describe(e).details[0];
    expect(after?.kind === "text" && after.parts[1]?.tone).toBe("accent");
  });

  it("turned off", () => {
    const e = webhookChanged(
      11,
      { enabled: true, url: acme },
      { enabled: false, url: acme },
    );
    expect(sentence(e)).toBe(
      "Operator stopped streaming the audit log to a webhook",
    );
    expect(lines(e)[0]).toBe("webhook on → off");
  });

  it("the URL changed, while on and while off", () => {
    expect(
      sentence(
        webhookChanged(
          12,
          { enabled: true, url: acme },
          { enabled: true, url: example },
        ),
      ),
    ).toBe(`Operator moved the audit log's webhook to ${example}`);
    const off = webhookChanged(
      13,
      { enabled: false, url: acme },
      { enabled: false, url: example },
    );
    expect(sentence(off)).toBe(
      `Operator set the audit log's webhook to ${example}`,
    );
    expect(lines(off)[0]).toBe(`endpoint ${acme} → ${example}`);
  });

  it("any other setting", () => {
    const e = entry(14, "settings.changed", {
      setting: "retention.events",
      before: "7d",
      after: "30d",
    });
    expect(sentence(e)).toBe("Operator changed retention.events");
    expect(lines(e)[0]).toBe('retention.events "7d" → "30d"');
  });
});

group("replay.started (§3.14)", () => {
  const started = (detail: Record<string, unknown> = {}) =>
    entry(
      15,
      "replay.started",
      {
        replay: "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S",
        against: "original",
        select: { app: "budget" },
        count: 3,
        skipped: 0,
        actions: { "budget.add_row": 3 },
        ...detail,
      },
      { apps: ["budget"] },
    );

  it("one action, as on the board", () => {
    expect(sentence(started())).toBe(
      "Operator replayed 3 failed calls to budget.add_row",
    );
    expect(describe(started()).tone).toBe("default");
  });

  it("one call", () => {
    expect(
      sentence(started({ count: 1, actions: { "budget.add_row": 1 } })),
    ).toBe("Operator replayed a failed call to budget.add_row");
  });

  it("two actions, most calls first", () => {
    expect(
      sentence(
        started({
          count: 5,
          actions: { "mailer.send_receipt": 2, "budget.add_row": 3 },
        }),
      ),
    ).toBe(
      "Operator replayed 5 failed calls to budget.add_row and mailer.send_receipt",
    );
  });

  it("three or more, and with the current rules", () => {
    expect(
      sentence(
        started({
          count: 12,
          against: "current",
          actions: { "a.x": 4, "b.y": 4, "c.z": 4 },
        }),
      ),
    ).toBe(
      "Operator replayed 12 failed calls to 3 actions with the current rules",
    );
  });

  it("Details: the live result, then actions, with, selected, skipped and replay", () => {
    expect(
      lines(
        started({
          skipped: 1,
          actions: { "budget.add_row": 3, "mailer.send_receipt": 1 },
          select: {
            app: "budget",
            rule: "invoice-to-budget",
            q: "inv",
            since: "2026-12-07T10:00:00.000Z",
            ids: ["evt_1", "evt_2"],
          },
        }),
      ).slice(0, 11),
    ).toEqual([
      "result (live rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S)",
      "actions budget.add_row · 3 calls",
      "actions mailer.send_receipt · 1 call",
      "with the rules as they ran",
      "selected app budget",
      "selected rule invoice-to-budget",
      "selected search inv",
      expect.stringMatching(/^selected since Dec 7, \d\d:00$/),
      "selected id evt_1",
      "selected id evt_2",
      "skipped 1 call",
    ]);
  });

  it("an empty selection is every failed call", () => {
    const l = lines(started({ select: {}, against: "current" }));
    expect(l).toContain("with the current rules");
    expect(l).toContain("selected every failed call");
    expect(l).toContain("replay rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S");
    expect(l.some((x) => x.startsWith("skipped"))).toBe(false);
  });

  it("drops what's missing", () => {
    const e = entry(16, "replay.started", {});
    expect(sentence(e)).toBe("Operator replayed failed calls");
    expect(lines(e)[0]).toMatch(/^credential /);
  });
});

group("a replay's result (§3.14)", () => {
  const replay = (
    progress: Partial<Replay["progress"]>,
    failures: Replay["failures"] = [],
  ): Replay => ({
    id: "rpl_1",
    at: "2026-12-07T10:00:00.000Z",
    actor: "operator",
    token: null,
    against: "original",
    select: {},
    count: 3,
    progress: {
      pending: 0,
      sending: 0,
      delivered: 0,
      failed: 0,
      untracked: 0,
      ...progress,
    },
    failures,
  });
  const failed = (
    outcome: "output_invalid" | "timeout" | "unreachable",
    event = "evt_1",
  ): Replay["failures"][number] => ({
    call: `call_${outcome}`,
    event,
    app: "budget",
    action: "add_row",
    reason: "not_retryable",
    last: {
      attempt: 2,
      startedAt: "2026-12-07T10:00:01.000Z",
      durationMs: 40,
      outcome,
    },
  });

  it("all delivered, in accent", () => {
    expect(replayResult(replay({ delivered: 3 }))).toEqual({
      text: "3 delivered",
      tone: "accent",
    });
  });

  it("failed again, with up to 2 distinct whys", () => {
    expect(
      replayResult(
        replay({ failed: 3 }, [
          failed("output_invalid"),
          failed("output_invalid"),
        ]),
      ),
    ).toEqual({ text: "3 failed again: schema mismatch", tone: "danger" });
    expect(
      replayResult(
        replay({ delivered: 1, failed: 3 }, [
          failed("output_invalid"),
          failed("timeout"),
          failed("unreachable"),
        ]),
      ).text,
    ).toBe("1 delivered · 3 failed again: schema mismatch, timeout, …");
  });

  it("still running, and untracked", () => {
    expect(
      replayResult(
        replay({ delivered: 1, pending: 1, sending: 0, untracked: 1 }),
      ),
    ).toEqual({
      text: "1 delivered · 1 running · 1 replayed again or deleted since",
      tone: "secondary",
    });
  });

  it("the failed lines link each event", () => {
    const [l] = failedLines(
      replay({ failed: 1 }, [failed("timeout", "evt_9")]),
    );
    expect(l && text(l.parts)).toBe("budget.add_row · evt_9 · timeout");
    expect(l?.parts.find((p) => p.event !== undefined)?.event).toBe("evt_9");
  });
});

it("an action the page doesn't know (§3.9)", () => {
  const e = entry(15, "member.promoted", { member: "mira", role: "admin" });
  expect(sentence(e)).toBe("Operator made a member change");
  expect(lines(e).slice(0, 3)).toEqual([
    "action member.promoted",
    'member "mira"',
    'role "admin"',
  ]);
  expect(sentence(entry(16, "hub.upgraded", {}, { actor: "hub" }))).toBe(
    "Hub made a hub change",
  );
});

group("missing or broken data (§3.10)", () => {
  it("a detail that can't be read is danger", () => {
    const e = { ...ruleApplied(17), detail: null };
    const d = describe(e);
    expect(`${d.actor} ${text(d.sentence)}`).toBe(
      "Operator made a rule change",
    );
    expect(d.tone).toBe("danger");
    expect(lines(e).slice(0, 2)).toEqual([
      "detail can't be read. koopla audit verify reports this entry. (danger)",
      "action rule.applied",
    ]);
  });

  it("never throws on odd values", () => {
    for (const action of [
      "rule.applied",
      "rule.rolled_back",
      "contract.published",
      "app.paired",
      "token.code_created",
      "token.revoked",
      "token.operator_created",
      "settings.changed",
      "member.invited",
      "member.invite_revoked",
      "member.joined",
      "member.signed_in_again",
      "member.sign_in_reset",
      "member.role_changed",
      "member.removed",
      "rule.paused",
      "rule.resumed",
      "rule.pinned",
      "rule.unpinned",
      "link.created",
      "link.revoked",
    ])
      for (const detail of [
        {},
        { added: [1, 2], version: 3, scopes: "x", before: [], after: 1 },
        { breaking: "x", previous: 2, expiresAt: "soon", reason: 7 },
        { rules: "x", cause: 1, released: "2", findings: [{ at: "/" }] },
        { rules: [], findings: { at: 1 }, breaking: -1 },
        {
          setting: "notifications.slack",
          before: { enabled: 1, kinds: "x", origin: 2 },
          after: [],
        },
        { setting: "hub.name", before: 1, after: null },
        { setting: "events.retention", before: "7", after: {} },
        { email: 1, role: 2, revoked: "x", expiresAt: 3, replacedBy: 4 },
      ])
        expect(() => describe(entry(18, action, detail))).not.toThrow();
  });

  it("an app id stays whole", () => {
    const long = "a".repeat(63);
    const e = contractPublished(
      19,
      { version: "1.0.0", previous: "0.9.0" },
      {
        app: long,
        apps: [long],
      },
    );
    expect(describe(e).actor).toBe(long);
  });
});

group("the URL (§4)", () => {
  it("keeps the values the page knows", () => {
    expect(
      auditSearch({ actor: "app", kind: "rule", app: "shop", q: "4f2a91c" }),
    ).toEqual({ actor: "app", kind: "rule", app: "shop", q: "4f2a91c" });
  });

  it("keeps the link kind, but no link actor: it has no chip", () => {
    expect(auditSearch({ actor: "link", kind: "link" })).toEqual({
      kind: "link",
    });
  });

  it("drops the rest", () => {
    expect(
      auditSearch({ actor: "people", kind: "access", app: "Shop!", q: "" }),
    ).toEqual({});
  });

  it("keeps a numeric search as text, up to 100 characters", () => {
    expect(auditSearch({ q: 42 })).toEqual({ q: "42" });
    expect(auditSearch({ q: "x".repeat(150) }).q).toHaveLength(100);
  });
});

/** An entry made by a member, as the hub reads it: with the member joined. */
const byMember = (
  seq: number,
  action: string,
  detail: AuditEntry["detail"],
  who: AuditEntry["member"] = {
    id: "mem_0123456789abcdef",
    name: "Alex N.",
    email: "alex@acme.io",
  },
  patch: Partial<AuditEntry> = {},
) =>
  entry(seq, action, detail, {
    actor: "member",
    token: "tok_5a1f0c3d9e7b2a48",
    member: who,
    ...patch,
  });

group("a member as the actor (§3.18)", () => {
  const applied = byMember(20, "rule.applied", {
    added: ["a"],
    changed: [],
    removed: [],
  });

  it("names the member, with their initials, and starts Details with by", () => {
    expect(describe(applied).actor).toBe("Alex N.");
    expect(sentence(applied)).toBe("Alex N. deployed 1 rule change");
    expect(initials(applied)).toBe("AN");
    expect(lines(applied)[0]).toBe("by Alex N. · alex@acme.io");
    expect(lines(applied)).toContain("credential tok_5a1f0c3d9e7b2a48");
  });

  it("falls back to the email when the name is empty", () => {
    const e = byMember(
      21,
      "rule.applied",
      {},
      {
        id: "mem_0123456789abcdef",
        name: "",
        email: "mira@acme.io",
      },
    );
    expect(describe(e).actor).toBe("mira@acme.io");
    expect(initials(e)).toBe("M");
  });

  it("says A member when the hub doesn't know them, and notes the token", () => {
    const e = byMember(22, "rule.applied", {}, null);
    expect(describe(e).actor).toBe("A member");
    expect(lines(e)[0]).toBe("member unknown (token tok_5a1f0c3d9e7b2a48)");
    expect(
      lines(byMember(23, "rule.applied", {}, null, { token: null }))[0],
    ).toBe("member unknown");
  });

  it("keeps a removed member's name", () => {
    expect(
      sentence(
        byMember(
          24,
          "rule.paused",
          { rules: ["a"] },
          {
            id: "mem_0123456789abcdef",
            name: "Mira K.",
            email: "mira@acme.io",
          },
        ),
      ),
    ).toBe("Mira K. paused rule a");
  });

  it("takes initials by the shared rule", () => {
    expect(memberInitials("Mira K.")).toBe("MK");
    expect(memberInitials("mira")).toBe("M");
    expect(memberInitials("  jean-luc picard")).toBe("JP");
    expect(memberInitials("Ада Лавлейс")).toBe("АЛ");
    expect(memberInitials("42 things")).toBe("#");
    expect(memberInitials("")).toBe("#");
    expect(memberInitials("Mira 2")).toBe("M");
  });

  it("an operator, hub and app keep theirs", () => {
    expect(actorName(entry(25, "rule.applied", {}))).toBe("Operator");
    expect(initials(entry(25, "rule.applied", {}))).toBe("OP");
  });
});

group("member.* (§3.19)", () => {
  const sentenceOf = (e: AuditEntry) => sentence(e);
  const detailsOf = (e: AuditEntry, n: number) => lines(e).slice(1, 1 + n);
  const JONAS = "jonas@acme.io";

  it("member.invited: the role with its article, and when it expires", () => {
    const e = byMember(30, "member.invited", {
      invite: "inv_0123456789abcdef",
      email: JONAS,
      role: "viewer",
      expiresAt: "2026-12-20T15:30:00.000Z",
    });
    expect(sentenceOf(e)).toBe("Alex N. invited jonas@acme.io as a viewer");
    const [invite, role, expires] = detailsOf(e, 3);
    expect(invite).toBe("invite inv_0123456789abcdef");
    expect(role).toBe("role viewer");
    expect(expires).toMatch(/^expires Dec 2\d, \d\d:\d\d$/);
    expect(describe(e).tone).toBe("default");
  });

  it.each([
    ["viewer", "a viewer"],
    ["editor", "an editor"],
    ["owner", "an owner"],
  ])("member.invited says %s as %s", (role, words) => {
    expect(
      sentenceOf(byMember(31, "member.invited", { email: JONAS, role })),
    ).toBe(`Alex N. invited ${JONAS} as ${words}`);
  });

  it("member.invited keeps a long email whole, in <bdi>", () => {
    const long = `${"a".repeat(64)}@${"b".repeat(60)}.example.org`;
    const d = describe(
      byMember(32, "member.invited", { email: long, role: "viewer" }),
    );
    expect(d.sentence.find((p) => p.text === long)?.id).toBe(true);
  });

  it("member.invite_revoked: withdrawn, or replaced with a new one", () => {
    const withdrawn = byMember(33, "member.invite_revoked", {
      invite: "inv_a",
      email: JONAS,
      replacedBy: null,
    });
    expect(sentenceOf(withdrawn)).toBe(
      "Alex N. withdrew the invite for jonas@acme.io",
    );
    expect(detailsOf(withdrawn, 1)).toEqual(["invite inv_a"]);
    const replaced = byMember(34, "member.invite_revoked", {
      invite: "inv_a",
      email: JONAS,
      replacedBy: "inv_b",
    });
    expect(sentenceOf(replaced)).toBe(
      "Alex N. replaced the invite for jonas@acme.io with a new one",
    );
    expect(detailsOf(replaced, 2)).toEqual([
      "invite inv_a",
      "replaced by inv_b",
    ]);
  });

  it("member.joined: the new member is the actor", () => {
    const e = byMember(
      35,
      "member.joined",
      {
        member: "mem_0123456789abcdef",
        email: JONAS,
        name: "Jonas B.",
        role: "viewer",
        invite: "inv_a",
      },
      { id: "mem_0123456789abcdef", name: "Jonas B.", email: JONAS },
    );
    expect(sentenceOf(e)).toBe("Jonas B. joined as a viewer");
    expect(detailsOf(e, 4)).toEqual([
      "member mem_0123456789abcdef",
      `email ${JONAS}`,
      "invite inv_a",
      "credential tok_5a1f0c3d9e7b2a48",
    ]);
  });

  it("member.signed_in_again", () => {
    const e = byMember(
      36,
      "member.signed_in_again",
      { member: "mem_0123456789abcdef", invite: "inv_a" },
      { id: "mem_0123456789abcdef", name: "Mira K.", email: "mira@acme.io" },
    );
    expect(sentenceOf(e)).toBe(
      "Mira K. signed in again with a new sign-in link",
    );
    expect(detailsOf(e, 2)).toEqual([
      "member mem_0123456789abcdef",
      "invite inv_a",
    ]);
  });

  it.each([
    [0, "Alex N. reset the sign-in for mira@acme.io"],
    [1, "Alex N. reset the sign-in for mira@acme.io and revoked 1 token"],
    [2, "Alex N. reset the sign-in for mira@acme.io and revoked 2 tokens"],
  ])("member.sign_in_reset with %i tokens revoked", (n, words) => {
    const revoked = ["tok_0000000000000001", "tok_0000000000000002"].slice(
      0,
      n,
    );
    const e = byMember(37, "member.sign_in_reset", {
      member: "mem_a",
      email: "mira@acme.io",
      invite: "inv_a",
      revoked,
    });
    expect(sentenceOf(e)).toBe(words);
    expect(detailsOf(e, 2 + n)).toEqual([
      "member mem_a",
      "invite inv_a",
      ...revoked.map((t) => `revoked ${t}`),
    ]);
  });

  it("member.role_changed: from and to, the new role in accent", () => {
    const e = byMember(38, "member.role_changed", {
      member: "mem_a",
      email: "mira@acme.io",
      before: "viewer",
      after: "editor",
    });
    expect(sentenceOf(e)).toBe(
      "Alex N. changed mira@acme.io from viewer to editor",
    );
    expect(detailsOf(e, 2)).toEqual(["member mem_a", "role viewer → editor"]);
    const role = describe(e).details[2];
    expect(role?.kind === "text" && role.parts[1]?.tone).toBe("accent");
  });

  it("member.removed: a routine change, with its role and each token revoked", () => {
    const e = byMember(39, "member.removed", {
      member: "mem_a",
      email: "mira@acme.io",
      role: "editor",
      revoked: ["tok_1", "tok_2"],
    });
    expect(sentenceOf(e)).toBe("Alex N. removed mira@acme.io, an editor");
    expect(describe(e).tone).toBe("default");
    expect(detailsOf(e, 4)).toEqual([
      "member mem_a",
      "role editor",
      "revoked tok_1",
      "revoked tok_2",
    ]);
  });

  it("the operator can make every one of them", () => {
    expect(
      sentence(
        entry(40, "member.removed", { email: "mira@acme.io", role: "viewer" }),
      ),
    ).toBe("Operator removed mira@acme.io, a viewer");
  });
});

/** A notification channel as an entry stores it. */
const channel = (
  enabled: boolean,
  kinds: string[],
  origin: string | null = null,
) => ({ enabled, kinds, origin });

const settingChanged = (setting: string, before: unknown, after: unknown) =>
  byMember(50, "settings.changed", { setting, before, after });

group("settings.changed, the new settings (§3.19)", () => {
  it("hub.name", () => {
    const e = settingChanged("hub.name", "hub.local", "acme-hub");
    expect(sentence(e)).toBe(
      "Alex N. renamed the hub from hub.local to acme-hub",
    );
    expect(lines(e)[1]).toBe("hub.name hub.local → acme-hub");
  });

  it("events.retention, as on the board", () => {
    const e = settingChanged("events.retention", 7, 30);
    expect(sentence(e)).toBe(
      "Alex N. changed event retention from 7 to 30 days",
    );
    expect(lines(e)[1]).toBe("events.retention 7d → 30d");
    const after = describe(e).details[1];
    expect(after?.kind === "text" && after.parts[1]?.tone).toBe("accent");
  });

  const SLACK = "https://hooks.slack.com";

  it("a channel turned on says where it sends, for Slack and webhook", () => {
    const slack = settingChanged(
      "notifications.slack",
      channel(false, ["contract_broke"]),
      channel(true, ["contract_broke"], SLACK),
    );
    expect(sentence(slack)).toBe(
      `Alex N. turned on Slack notifications to ${SLACK}`,
    );
    expect(lines(slack).slice(1, 3)).toEqual([
      "notifications off → on",
      `endpoint none → ${SLACK}`,
    ]);
    expect(
      sentence(
        settingChanged(
          "notifications.webhook",
          channel(false, []),
          channel(true, ["rule_failing"], "https://ops.acme.io"),
        ),
      ),
    ).toBe("Alex N. turned on webhook notifications to https://ops.acme.io");
  });

  it("email has no URL", () => {
    const e = settingChanged(
      "notifications.email",
      channel(false, []),
      channel(true, ["contract_broke", "rule_failing"]),
    );
    expect(sentence(e)).toBe("Alex N. turned on email notifications");
    expect(lines(e).slice(1, 3)).toEqual([
      "notifications off → on",
      "sends nothing → contract breaks, failing rules",
    ]);
  });

  it("turned off", () => {
    const e = settingChanged(
      "notifications.slack",
      channel(true, ["contract_broke"], SLACK),
      channel(false, ["contract_broke"], SLACK),
    );
    expect(sentence(e)).toBe("Alex N. turned off Slack notifications");
    expect(lines(e)[1]).toBe("notifications on → off");
    expect(lines(e)).not.toContain(expect.stringMatching(/^endpoint/));
  });

  it("the URL changed", () => {
    const e = settingChanged(
      "notifications.slack",
      channel(true, ["contract_broke"], SLACK),
      channel(true, ["contract_broke"], "https://hooks.example.org"),
    );
    expect(sentence(e)).toBe(
      "Alex N. moved Slack notifications to https://hooks.example.org",
    );
    expect(lines(e)[1]).toBe(`endpoint ${SLACK} → https://hooks.example.org`);
  });

  it("the kinds changed", () => {
    const e = settingChanged(
      "notifications.slack",
      channel(true, ["contract_broke"], SLACK),
      channel(true, ["contract_broke", "rule_failing"], SLACK),
    );
    expect(sentence(e)).toBe("Alex N. changed what Slack notifications send");
    expect(lines(e)[1]).toBe(
      "sends contract breaks → contract breaks, failing rules",
    );
  });

  it("sends nothing when the last kind goes", () => {
    const e = settingChanged(
      "notifications.webhook",
      channel(true, ["rule_failing"], SLACK),
      channel(true, [], SLACK),
    );
    expect(lines(e)[1]).toBe("sends failing rules → nothing");
  });

  it("says the first change that applies, and lists them all", () => {
    const e = settingChanged(
      "notifications.slack",
      channel(false, ["contract_broke"], SLACK),
      channel(true, ["rule_failing"], "https://hooks.example.org"),
    );
    expect(sentence(e)).toBe(
      "Alex N. turned on Slack notifications to https://hooks.example.org",
    );
    expect(lines(e).slice(1, 4)).toEqual([
      "notifications off → on",
      "sends contract breaks → failing rules",
      `endpoint ${SLACK} → https://hooks.example.org`,
    ]);
    const off = settingChanged(
      "notifications.slack",
      channel(true, ["contract_broke"], SLACK),
      channel(false, ["rule_failing"], "https://hooks.example.org"),
    );
    expect(sentence(off)).toBe("Alex N. turned off Slack notifications");
  });

  it("a kind it doesn't know is written as stored", () => {
    expect(
      lines(
        settingChanged(
          "notifications.slack",
          channel(true, ["contract_broke"], SLACK),
          channel(true, ["contract_broke", "app_offline"], SLACK),
        ),
      )[1],
    ).toBe("sends contract breaks → contract breaks, app_offline");
  });

  it("a setting with no change it can say falls back to a plain sentence", () => {
    const same = channel(true, ["contract_broke"], SLACK);
    expect(sentence(settingChanged("notifications.slack", same, same))).toBe(
      "Alex N. changed Slack notifications",
    );
    expect(sentence(settingChanged("notifications.slack", "x", "y"))).toBe(
      "Alex N. changed notifications.slack",
    );
    expect(sentence(settingChanged("hub.name", 1, 2))).toBe(
      "Alex N. renamed the hub",
    );
  });

  it("audit.webhook is unchanged", () => {
    const e = webhookChanged(
      51,
      { enabled: false, url: null },
      { enabled: true, url: "https://logs.acme.io/…" },
    );
    expect(sentence(e)).toBe(
      "Operator started streaming the audit log to https://logs.acme.io/…",
    );
  });
});
