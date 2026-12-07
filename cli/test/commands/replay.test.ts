// koopla replay in every state of spec cli-replay §10, each in pretty,
// no-color and json (ADR-0006 §9, ADR-0024 §10). The Designer reviews the
// pretty snapshots against the spec's samples.
import type { RuleSet } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { commands } from "../../src/commands/index.js";
import { replay } from "../../src/commands/replay/index.js";
import { cleanApps } from "../support/apps.js";
import { problem, scriptedHub } from "../support/hub.js";
import {
  capture,
  snapshot,
  type Invocation,
  type ModeName,
} from "../support/modes.js";
import {
  attempt,
  call,
  evt,
  failure,
  item,
  nothingToReplay,
  REPLAY_ID,
  replayHub,
  replayInvocation,
  RULE,
  rulesChanged,
  tooLarge,
  type ReplayScript,
} from "../support/replay-hub.js";
import { OPERATOR_TOKEN } from "../support/rules-hub.js";

const ENV = {
  npm_command: "exec",
  KOOPLA_OPERATOR_TOKEN: OPERATOR_TOKEN,
  TZ: "UTC",
};

/** The spec's session: 3 failed calls to budget.add_row from 3 events. */
const THREE = [item(1), item(2), item(3)];

interface State extends Partial<ReplayScript> {
  readonly argv?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly answers?: readonly string[];
  readonly modes?: readonly ModeName[];
  /** The json run's arguments, --yes by default when it would ask. */
  readonly json?: readonly string[];
  readonly columns?: number;
}

function invocation(s: State): Invocation {
  const hub = replayInvocation({ plan: THREE, ...s });
  return {
    commands: [replay],
    env: s.env ?? ENV,
    fetch: hub.fetch,
    now: hub.now,
    sleep: hub.sleep,
    ...(s.columns === undefined ? {} : { columns: s.columns }),
  };
}

async function state(name: string, s: State = {}): Promise<void> {
  const argv = ["replay", ...(s.argv ?? ["--app", "budget"])];
  const modes = s.modes ?? ["pretty", "no-color", "json"];
  const terminal = modes.filter((mode) => mode !== "json");
  if (terminal.length > 0)
    await snapshot(
      `commands/replay.${name}`,
      argv,
      { ...invocation(s), answers: s.answers ?? ["y\r"] },
      terminal,
    );
  if (modes.includes("json"))
    await snapshot(
      `commands/replay.${name}`,
      s.json === undefined ? [...argv, "--yes"] : ["replay", ...s.json],
      invocation(s),
      ["json"],
    );
}

afterAll(cleanApps);

describe("koopla replay: the session (§1)", () => {
  it("session: find, plan, yes, start, delivered, audit line", async () => {
    await state("session");
  });

  it("yes: --yes answers the question", async () => {
    await state("yes", {
      argv: ["--app", "budget", "--yes"],
      modes: ["pretty", "no-color"],
    });
    await state("yes", { modes: ["json"] });
  });

  it("one-event: the find line names the event", async () => {
    await state("one-event", { argv: [evt(1)], plan: [item(1)] });
  });

  it("several-actions: one row per action, most calls first", async () => {
    await state("several-actions", {
      argv: ["--all"],
      plan: [
        item(1),
        item(2, { reason: "attempts_exhausted", attempts: 5 }),
        item(3, { app: "mailer", action: "send_receipt", rule: "receipt" }),
        item(4, {
          app: "crm",
          action: "add_note",
          rule: "notes-to-crm",
          reason: "expired",
          attempts: 0,
        }),
        item(5, { rule: "refunds" }),
      ],
    });
  });

  it("current: --against current, with the revision it runs", async () => {
    await state("current", {
      argv: ["--app", "budget", "--against", "current"],
      plan: THREE.map((c) => ({ ...c, ruleSet: { from: 8, to: 9 } })),
    });
  });

  it("current-moved-action: the rule now calls another action", async () => {
    const revision8: RuleSet = {
      revision: 8,
      commit: "main@4f2a91c",
      appliedAt: "2026-12-06T15:00:00.000Z",
      rules: [
        {
          rule: RULE,
          on: "invoicer.invoice.created",
          call: "budget.append",
          source: "rules/invoice-to-budget.yaml",
          digest: `sha256:${"1".repeat(64)}`,
          definition: {
            rule: RULE,
            on: "invoicer.invoice.created",
            call: "budget.append",
            map: { amount: "$.total" },
          },
        },
      ],
    };
    await state("current-moved-action", {
      argv: ["--app", "budget", "--against", "current"],
      plan: THREE.map((c) => ({ ...c, ruleSet: { from: 8, to: 9 } })),
      revisions: { 8: revision8 },
    });
  });

  it("long-action: a name over 32 columns keeps a 2-space gap", async () => {
    await state("long-action", {
      plan: [
        item(1, {
          app: "accounts-receivable-ledger",
          action: "record_customer_invoice_line",
        }),
        item(2),
      ],
    });
  });

  it("hub-name-injection: the hub's name is cleaned", async () => {
    await state("hub-name-injection", { name: "hub\u001b[2J.local" });
  });

  it("help", async () => {
    await state("help", { argv: ["--help"], modes: ["pretty", "no-color"] });
    await state("help", { modes: ["json"], json: ["--help"] });
  });

  it("is first in koopla --help's Hub group (§7)", async () => {
    const { host } = await capture(["--help"], "no-color", { commands });
    expect(host.text("stdout")).toContain(
      "  Hub\n    replay           Run failed calls again\n    audit verify",
    );
  });

  it("plans, starts and reads, sending the same request twice", async () => {
    const hub = replayHub({ plan: THREE });
    const scripted = scriptedHub(hub.routes);
    const { exit } = await capture(
      ["replay", "--app", "budget", "--yes"],
      "json",
      {
        commands: [replay],
        env: ENV,
        fetch: () => scripted.fetch,
        now: hub.now,
        sleep: hub.sleep,
      },
    );
    expect(exit).toBe(0);
    expect(
      scripted.requests.map((r) => [r.method, new URL(r.url).pathname]),
    ).toEqual([
      ["GET", "/api/v1/hub"],
      ["POST", "/api/v1/replays/plan"],
      ["POST", "/api/v1/replays"],
      ["GET", `/api/v1/replays/${REPLAY_ID}`],
    ]);
    expect(scripted.requests[1]?.body).toEqual({
      select: { app: "budget" },
      against: "original",
    });
    expect(scripted.requests[2]?.body).toEqual(scripted.requests[1]?.body);
  });
});

describe("koopla replay: answers other than yes (§5)", () => {
  it("no: nothing replayed", async () => {
    await state("no", { answers: ["n\r"], modes: ["pretty", "no-color"] });
  });

  it("needs-answer: the plan prints, then the error", async () => {
    await state("needs-answer", {
      modes: ["piped", "json"],
      json: ["--app", "budget"],
    });
  });

  it("nothing: no failed calls match", async () => {
    await state("nothing", { plan: [] });
  });

  it("nothing-ids: the ids have no failed calls", async () => {
    await state("nothing-ids", {
      argv: [evt(1)],
      plan: [],
      missing: [evt(1)],
      json: [evt(1)],
    });
    await state("nothing-ids-several", {
      argv: [evt(1), evt(2), call(3)],
      plan: [],
      missing: [evt(1), evt(2), call(3)],
      json: [evt(1), evt(2), call(3)],
    });
  });

  it("nothing-at-start: 409 nothing_to_replay after the plan", async () => {
    await state("nothing-at-start", { start: nothingToReplay });
  });
});

describe("koopla replay: skips (§3)", () => {
  it("skip-no-input: map failed, so original has nothing to send", async () => {
    await state("skip-no-input", {
      plan: [
        ...THREE,
        item(4, {
          reason: "mapping_error",
          attempts: 0,
          skip: { code: "no_input" },
        }),
      ],
    });
  });

  it("skip-rule-not-active", async () => {
    await state("skip-rule-not-active", {
      argv: ["--app", "budget", "--against", "current"],
      plan: [
        ...THREE.map((c) => ({ ...c, ruleSet: { from: 8, to: 9 } })),
        item(4, { rule: "old-rule", skip: { code: "rule_not_active" } }),
      ],
    });
  });

  it("skip-rule-not-matching: names the event it came from", async () => {
    await state("skip-rule-not-matching", {
      argv: ["--app", "budget", "--against", "current"],
      plan: [
        ...THREE.map((c) => ({ ...c, ruleSet: { from: 8, to: 9 } })),
        item(4, { skip: { code: "rule_not_matching" } }),
      ],
      event: { status: 200, body: eventDetail(evt(4)) },
    });
  });

  it("skip-map-failed: the first problem, then the fix", async () => {
    await state("skip-map-failed", {
      argv: ["--app", "budget", "--against", "current"],
      plan: [
        ...THREE.map((c) => ({ ...c, ruleSet: { from: 8, to: 9 } })),
        item(4, {
          skip: {
            code: "map_failed",
            problems: [
              { code: "type", at: "/total", message: "must be a number" },
            ],
          },
        }),
      ],
    });
  });

  it("skip-changed: after the start line", async () => {
    await state("skip-changed", {
      start: [item(1), item(2), item(3, { skip: { code: "changed" } })],
    });
  });

  it("skips-more-than-5: 5 ids, then how many more", async () => {
    await state("skips-more-than-5", {
      argv: [evt(1), evt(2), evt(3), evt(4)],
      json: [evt(1), evt(2), evt(3), evt(4), "--yes"],
      plan: [
        item(1),
        ...Array.from({ length: 17 }, (_, i) =>
          item(i + 2, {
            reason: "mapping_error",
            attempts: 0,
            skip: { code: "no_input" },
          }),
        ),
      ],
    });
  });

  it("all-skipped: the warnings, then nothing to replay", async () => {
    await state("all-skipped", {
      plan: [
        item(1, {
          reason: "mapping_error",
          attempts: 0,
          skip: { code: "no_input" },
        }),
      ],
    });
  });

  it("start-differs: the hub took more, or fewer, than the plan", async () => {
    // 81 columns: at 80 the detail would drop to "…" (OUTPUT.md §8).
    await state("start-differs", {
      columns: 100,
      start: [...THREE, item(4)],
      reads: [{ progress: { delivered: 4 } }],
    });
    await state("start-differs-fewer", {
      columns: 100,
      start: [item(1), item(2)],
    });
  });
});

describe("koopla replay: the wait (§4)", () => {
  it("delivered: one call", async () => {
    await state("delivered", {
      argv: [call(1)],
      json: [call(1), "--yes"],
      plan: [item(1)],
      reads: [{ progress: { sending: 1 } }, { progress: {} }],
    });
  });

  it("failed-again: E-REPLAY-FAILED lists each failure", async () => {
    await state("failed-again", {
      reads: [
        { progress: { pending: 2 } },
        {
          progress: { delivered: 1 },
          failures: [
            failure(1),
            failure(2, {
              reason: "attempts_exhausted",
              last: attempt({ outcome: "timeout", durationMs: 10_000 }),
            }),
          ],
        },
      ],
    });
  });

  it("failed-again-more-than-10", async () => {
    const plan = Array.from({ length: 24 }, (_, i) => item(i + 1));
    await state("failed-again-more-than-10", {
      plan,
      reads: [
        {
          progress: { delivered: 0, failed: 24 },
          failures: plan
            .slice(0, 10)
            .map((_, i) =>
              failure(i + 1, i % 3 === 0 ? { reason: "outcome_unknown" } : {}),
            ),
        },
      ],
    });
  });

  it("still-running-offline: budget is offline, so they're queued", async () => {
    await state("still-running-offline", {
      reads: [{ progress: { delivered: 1, pending: 2 } }],
      app: { status: 200, body: offlineApp() },
    });
  });

  it("still-running-and-failed: the warning, then the error", async () => {
    await state("still-running-and-failed", {
      plan: [...THREE, item(4)],
      reads: [
        {
          progress: { delivered: 1, sending: 2 },
          failures: [failure(4)],
        },
      ],
    });
  });

  it("lost-touch: 3 reads in a row fail", async () => {
    await state("lost-touch", {
      reads: [{ progress: { delivered: 1, pending: 2 } }, { fail: "refused" }],
    });
  });

  it("no-wait: starts, then exits", async () => {
    await state("no-wait", { argv: ["--app", "budget", "--no-wait"] });
  });
});

describe("koopla replay: errors (§6)", () => {
  it.each([
    ["error-nothing-named", []],
    ["error-all-and-more", ["--all", "--app", "budget"]],
    ["error-bad-id", ["invoice-123"]],
    ["error-bad-time", ["--since", "2days"]],
    ["error-since-after-until", ["--since", "1h", "--until", "3h"]],
    ["error-bad-against", ["--app", "budget", "--against", "latest"]],
  ])("%s", async (name, argv) => {
    await state(name, { argv, json: argv });
  });

  it("error-too-many-ids", async () => {
    const argv = Array.from({ length: 140 }, (_, i) => call(i));
    await state("error-too-many-ids", { argv, json: argv });
  });

  it("error-too-large: tries add the filters not used", async () => {
    await state("error-too-large", { plan: tooLarge });
    await state("error-too-large-all", {
      argv: ["--all"],
      json: ["--all"],
      plan: tooLarge,
    });
  });

  it("error-rules-changed", async () => {
    await state("error-rules-changed", {
      argv: ["--app", "budget", "--against", "current"],
      plan: THREE.map((c) => ({ ...c, ruleSet: { from: 8, to: 9 } })),
      start: rulesChanged,
    });
  });

  it("error-start-timeout: the replay may have started", async () => {
    await state("error-start-timeout", { start: { fail: "timeout" } });
  });

  it("error-hub-error: the problem's detail and code", async () => {
    await state("error-hub-error", {
      plan: {
        status: 500,
        body: problem(500, "internal", "The database is locked."),
      },
      json: ["--app", "budget"],
    });
  });

  it("token-missing", async () => {
    await state("token-missing", {
      env: { npm_command: "exec", TZ: "UTC" },
      json: ["--app", "budget"],
    });
  });

  it("token-refused", async () => {
    await state("token-refused", {
      hub: {
        status: 401,
        body: problem(401, "unauthenticated", "Send a token."),
      },
      json: ["--app", "budget"],
    });
  });

  it("hub-unreachable", async () => {
    await state("hub-unreachable", {
      hub: { fail: "refused" },
      json: ["--app", "budget"],
    });
  });

  it("not-a-hub", async () => {
    await state("not-a-hub", {
      hub: { status: 200, body: "<html></html>" },
      json: ["--app", "budget"],
    });
  });

  it("plain-http: a remote hub over http", async () => {
    const url = "http://hub.lan:7400";
    await state("plain-http", {
      url,
      env: { ...ENV, KOOPLA_HUB: url },
    });
  });
});

function eventDetail(id: string): unknown {
  return {
    id,
    app: "invoicer",
    event: "invoice.created",
    receivedAt: "2026-12-07T10:30:00.000Z",
    valid: true,
    status: "failed",
    changes: 2,
    version: "2.0.0",
    payload: { total: 42 },
    ruleSet: 8,
    deliveries: [],
  };
}

function offlineApp(): unknown {
  return {
    app: "budget",
    firstSeenAt: "2026-12-01T09:00:00.000Z",
    transport: { kind: "http", url: "http://localhost:4001/koopla" },
    presence: { status: "offline", lastSeenAt: "2026-12-07T10:40:00.000Z" },
    current: {
      app: "budget",
      version: "3.1.0",
      digest: `sha256:${"0".repeat(64)}`,
      publishedAt: "2026-12-01T09:00:00.000Z",
      actions: 2,
      events: 0,
    },
  };
}
