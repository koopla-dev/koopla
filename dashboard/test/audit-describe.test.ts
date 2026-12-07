// The Audit page's words (spec §3): each action's sentence and Details,
// the shared lines, and what missing or broken data shows.
import type { AuditEntry } from "@koopla/spec/types";
import { describe as group, expect, it } from "vitest";
import {
  describe,
  type DetailLine,
  type Part,
} from "../src/pages/audit/describe.js";
import { auditSearch } from "../src/pages/audit/search.js";
import {
  appPaired,
  codeCreated,
  contractPublished,
  entry,
  operatorCreated,
  ruleApplied,
  ruleRolledBack,
  tokenRevoked,
  webhookChanged,
} from "./audit-data.js";

const text = (parts: readonly Part[]) => parts.map((p) => p.text).join("");
const sentence = (e: AuditEntry) => {
  const d = describe(e);
  return `${d.actor} ${text(d.sentence)}`;
};
/** Each line as "key value"; apps and hash lines in their own words. */
const lines = (e: AuditEntry) =>
  describe(e).details.map((l: DetailLine) => {
    if (l.kind === "apps") return `apps ${l.apps.join("  ")}`;
    if (l.kind === "hash") return `hash ${l.hash.slice(0, 12)}…`;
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

  it("with breaking changes is danger, one line each", () => {
    const e = contractPublished(4, {
      version: "3.1.0",
      previous: "3.0.2",
      breaking: [
        { message: "add_row › output.amount  number → string" },
        { message: "add_row › output.currency  removed" },
        { message: "add_row › input.category  now required" },
        { message: "sync_row › input.rowId  string → integer" },
      ],
    });
    expect(sentence(e)).toBe(
      "budget published contract v3.1.0 with 4 breaking changes",
    );
    expect(describe(e).tone).toBe("danger");
    expect(lines(e).slice(1, 3)).toEqual([
      "breaking add_row › output.amount  number → string (danger)",
      "breaking add_row › output.currency  removed (danger)",
    ]);
  });

  it("without a version, says a contract", () => {
    expect(sentence(contractPublished(5, {}))).toBe(
      "budget published a contract",
    );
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

it("an action the page doesn't know (§3.9)", () => {
  const e = entry(
    15,
    "replay.started",
    { calls: 3, to: "budget.add_row" },
    { apps: ["budget"] },
  );
  expect(sentence(e)).toBe("Operator made a replay change");
  expect(lines(e).slice(0, 3)).toEqual([
    "action replay.started",
    "calls 3",
    'to "budget.add_row"',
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
    ])
      for (const detail of [
        {},
        { added: [1, 2], version: 3, scopes: "x", before: [], after: 1 },
        { breaking: "x", previous: 2, expiresAt: "soon", reason: 7 },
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
