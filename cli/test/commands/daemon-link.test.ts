// koopla daemon link, daemon unlink and daemon status's link block in every
// state of design/specs/cli-link.md §11, each in pretty, no-color and json
// (ADR-0035 §13). There is no artboard: the Designer reviews the pretty
// snapshots against the spec's samples. The local hub's /api/v1/upstream is
// scripted (test/support/upstream.ts); the daemon runs on a FakeMachine.
import type { Upstream } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { link } from "../../src/commands/daemon/link.js";
import { status } from "../../src/commands/daemon/status.js";
import { unlink } from "../../src/commands/daemon/unlink.js";
import { problem, scriptedHub, type Request } from "../support/hub.js";
import { FakeMachine, HOMEDIR } from "../support/machine.js";
import { capture, snapshot, type ModeName } from "../support/modes.js";
import {
  CODE,
  DEFAULT_APPS,
  linked,
  localApp,
  localRoutes,
  NOW,
  reconnecting,
  REVOKED,
  sharedApp,
  TEAM,
  UNLINKED,
  type LocalScript,
} from "../support/upstream.js";
import { rmSync } from "node:fs";

const commands = [status, link, unlink];
const RUNNING = { running: { version: "0.1.0", entry: true } } as const;
const DOWN = "\u001b[B";
const ALL: readonly ModeName[] = ["pretty", "no-color", "json"];
const ASKED: readonly ModeName[] = ["pretty", "no-color"];

interface Case {
  readonly script?: LocalScript;
  readonly answers?: readonly string[];
  readonly columns?: number;
  readonly running?: boolean;
  readonly modes?: readonly ModeName[];
}

function invocationOf(c: Case) {
  const machine = new FakeMachine(c.running === false ? {} : RUNNING);
  return machine.invocation({
    commands,
    now: () => NOW,
    env: { TZ: "UTC" },
    fetch: () => scriptedHub(machine.routes(localRoutes(c.script ?? {}))).fetch,
    ...(c.answers === undefined ? {} : { answers: c.answers }),
    ...(c.columns === undefined ? {} : { columns: c.columns }),
  });
}

async function state(
  name: string,
  argv: readonly string[],
  c: Case = {},
): Promise<void> {
  await snapshot(
    `commands/daemon-${name}`,
    ["daemon", ...argv],
    invocationOf(c),
    c.modes ?? ALL,
  );
}

/** The requests one run sends to the local hub's /api/v1/upstream. */
async function sentBy(
  argv: readonly string[],
  c: Case,
  mode: ModeName = "json",
): Promise<{ exit: number; sent: Request[] }> {
  const sent: Request[] = [];
  const machine = new FakeMachine(RUNNING);
  const { exit } = await capture(
    ["daemon", ...argv, ...(mode === "json" ? ["--json"] : [])],
    mode,
    machine.invocation({
      commands,
      now: () => NOW,
      fetch: () =>
        scriptedHub(machine.routes(localRoutes(c.script ?? {}, sent))).fetch,
      ...(c.answers === undefined ? {} : { answers: c.answers }),
    }),
  );
  return { exit, sent };
}

const ok = (body: Upstream) => ({ status: 200, body });
const LINK = ["link", TEAM, "--code", CODE];
const APPS = ["--app", "notes", "--app", "budget-sync"];

afterAll(() => {
  rmSync(HOMEDIR, { recursive: true, force: true });
});

describe("koopla daemon status: the link block (§3)", () => {
  it("linked", async () => {
    await state("status.linked", ["status"], { script: { get: [linked()] } });
  });

  it("reconnecting: the team hub can't be reached", async () => {
    await state("status.reconnecting", ["status"], {
      script: { get: [reconnecting()] },
    });
  });

  it("reconnecting: a session is down", async () => {
    await state("status.session-down", ["status"], {
      script: {
        get: [
          reconnecting({
            since: new Date(NOW - 40_000).toISOString(),
            error: {
              code: "session_unanswered",
              detail: "notes's session to hub.team.dev stopped answering",
            },
            apps: [sharedApp("notes", { session: false })],
          }),
        ],
      },
    });
  });

  it("not linked", async () => {
    await state("status.not-linked", ["status"], {
      script: { get: [UNLINKED] },
    });
  });

  it("revoked", async () => {
    await state("status.revoked", ["status"], { script: { get: [REVOKED] } });
  });

  it("linked with 3 waiting and 1 refused", async () => {
    await state("status.outbox", ["status"], {
      script: { get: [reconnecting({ outbox: { waiting: 3, failed: 1 } })] },
    });
  });

  it("a 32-app link", async () => {
    const apps = Array.from({ length: 32 }, (_, i) =>
      sharedApp(`app${String(i + 1).padStart(2, "0")}`, { online: i % 3 > 0 }),
    );
    await state("status.32-apps", ["status"], {
      script: { get: [linked({ apps })] },
    });
  });

  it("the local hub stopped: no block", async () => {
    await state("status.stopped-link", ["status"], {
      running: false,
      script: { get: [linked()] },
    });
  });

  it("a local hub from before links: no block", async () => {
    await state("status.no-upstream", ["status"], {
      script: {
        get: [{ status: 404, body: problem(404, "not_found", "No route.") }],
      },
    });
  });

  it("odd data: a 63-character name on the team hub, at width 60", async () => {
    const long = "a".repeat(42);
    await state("status.odd-60", ["status"], {
      columns: 60,
      script: {
        get: [
          linked({
            link: "abcdefghijklmnopqrst",
            apps: [
              {
                app: long,
                as: `abcdefghijklmnopqrst-${long}`,
                online: true,
                session: true,
              },
              sharedApp("notes", {
                link: "abcdefghijklmnopqrst",
                online: false,
              }),
            ],
          }),
        ],
      },
    });
  });

  it("odd data: width 200", async () => {
    await state("status.wide", ["status"], {
      columns: 200,
      script: { get: [reconnecting()] },
    });
  });
});

describe("koopla daemon link (§4)", () => {
  it("both prompts answered", async () => {
    await state("link.asked", ["link", TEAM], {
      modes: ASKED,
      script: { get: [UNLINKED], put: ok(linked()) },
      answers: [`kpl7q4m2x\r`, ` ${DOWN} \r`],
    });
  });

  it("the apps prompt: at least one", async () => {
    await state("link.choose-one", ["link", TEAM, "--code", CODE], {
      modes: ASKED,
      script: { get: [UNLINKED], put: ok(linked()) },
      // Enter with nothing chosen, then Ctrl-C: the screen keeps the line.
      answers: ["\r\u0003"],
    });
  });

  it("an id over 42 characters is left out of the list", async () => {
    await state("link.long-id", ["link", TEAM, "--code", CODE], {
      modes: ASKED,
      script: {
        get: [UNLINKED],
        put: ok(linked({ apps: [sharedApp("notes")] })),
        apps: [...DEFAULT_APPS, localApp("x".repeat(43))],
      },
      answers: [`${DOWN} \r`],
    });
  });

  it("linked", async () => {
    await state("link.linked", [...LINK, ...APPS], {
      script: { get: [UNLINKED], put: ok(linked()) },
    });
  });

  it("linked with one app", async () => {
    await state("link.linked-one", [...LINK, "--app", "notes"], {
      script: {
        get: [UNLINKED],
        put: ok(linked({ apps: [sharedApp("notes")] })),
      },
    });
  });

  it("linked again with a new code", async () => {
    await state("link.again", [...LINK, ...APPS], {
      script: { get: [linked()], put: ok(linked()) },
    });
  });

  it("waits for linked", async () => {
    const { exit, sent } = await sentBy([...LINK, ...APPS], {
      script: {
        get: [UNLINKED, reconnecting(), linked()],
        put: ok(reconnecting()),
      },
    });
    expect(exit).toBe(0);
    expect(sent.map((r) => r.method)).toEqual(["GET", "PUT", "GET", "GET"]);
    expect(sent[1]?.body).toEqual({
      hub: TEAM,
      code: CODE,
      apps: ["notes", "budget-sync"],
    });
  });

  it("W-LINK-RECONNECTING: not linked in 15 s", async () => {
    await state("link.reconnecting", [...LINK, ...APPS], {
      script: { get: [UNLINKED, reconnecting()], put: ok(reconnecting()) },
    });
  });

  it("changed apps", async () => {
    await state(
      "link.changed",
      ["link", TEAM, "--app", "notes", "--app", "time-tracker"],
      {
        script: {
          get: [linked()],
          put: ok(
            linked({ apps: [sharedApp("notes"), sharedApp("time-tracker")] }),
          ),
        },
      },
    );
  });

  it("changed apps: asked, with the shared ones chosen", async () => {
    await state("link.changed-asked", ["link", TEAM], {
      modes: ASKED,
      script: {
        get: [linked()],
        put: ok(
          linked({
            apps: [
              sharedApp("budget-sync", { online: false }),
              sharedApp("notes"),
              sharedApp("time-tracker"),
            ],
          }),
        ),
      },
      answers: [`${DOWN}${DOWN} \r`],
    });
  });

  it("no changes", async () => {
    await state("link.no-changes", ["link", TEAM, ...APPS], {
      script: { get: [linked()] },
    });
  });

  it("E-DAEMON-NOT-RUNNING", async () => {
    await state("link.not-running", [...LINK], { running: false });
  });

  for (const [reason, code, extra] of [
    ["invalid", "pairing_code_invalid", {}],
    ["wrong_kind", "pairing_code_invalid", { reason: "wrong_kind" }],
    ["expired", "pairing_code_expired", {}],
    ["used", "pairing_code_used", {}],
  ] as const) {
    it(`E-LINK-CODE: ${reason}`, async () => {
      const status = code === "pairing_code_invalid" ? 400 : 410;
      await state(`link.code-${reason.replace("_", "-")}`, [...LINK, ...APPS], {
        script: {
          get: [UNLINKED],
          put: {
            status,
            body: problem(status, code, "The code doesn't work.", extra),
          },
        },
      });
    });
  }

  it("E-TOO-MANY-ATTEMPTS", async () => {
    await state("link.too-many", [...LINK, ...APPS], {
      script: {
        get: [UNLINKED],
        put: {
          status: 429,
          body: problem(429, "too_many_attempts", "Too many codes tried."),
          headers: { "retry-after": "42" },
        },
      },
    });
  });

  it("E-LINK-UNREACHABLE", async () => {
    await state("link.unreachable", [...LINK, ...APPS], {
      script: {
        get: [UNLINKED],
        put: {
          status: 502,
          body: problem(
            502,
            "upstream_unreachable",
            "hub.team.dev isn't answering: connection refused",
          ),
        },
      },
    });
  });

  it("E-LINK-UNSUPPORTED", async () => {
    await state("link.unsupported", [...LINK, ...APPS], {
      script: {
        get: [UNLINKED],
        put: {
          status: 502,
          body: problem(502, "upstream_unsupported", "No /api/v1/links."),
        },
      },
    });
  });

  it("E-LINK-OTHER-HUB", async () => {
    await state(
      "link.other-hub",
      ["link", "https://hub.other.dev", "--code", CODE, ...APPS],
      { script: { get: [linked()] } },
    );
  });

  it("E-LINK-INSECURE-URL", async () => {
    await state("link.insecure", [
      "link",
      "http://hub.team.dev",
      "--code",
      CODE,
    ]);
  });

  it("E-LINK-APP-UNKNOWN: a typo", async () => {
    await state("link.app-unknown", [...LINK, "--app", "note"], {
      script: { get: [UNLINKED] },
    });
  });

  it("E-LINK-APP-UNKNOWN: no apps on the local hub", async () => {
    await state("link.no-apps", [...LINK], {
      script: { get: [UNLINKED], apps: [] },
    });
  });

  it("E-LINK-APP-ID-TOO-LONG", async () => {
    const long = "x".repeat(43);
    await state(
      "link.id-too-long",
      [...LINK, "--app", long, "--app", "notes"],
      {
        script: { get: [UNLINKED], apps: [...DEFAULT_APPS, localApp(long)] },
      },
    );
  });

  it("E-BAD-ARGUMENT: not a link code", async () => {
    await state("link.bad-code", ["link", TEAM, "--code", "hello"]);
  });

  it("E-NEEDS-ANSWER: no code and no terminal", async () => {
    const { exit } = await sentBy(["link", TEAM, ...APPS], {
      script: { get: [UNLINKED] },
    });
    expect(exit).toBe(2);
  });

  it("odd data: an ANSI injection in the daemon's why, at width 60", async () => {
    const injected = reconnecting({
      error: {
        code: "refused",
        detail: "hub.team.dev answered \u001b[2J\u001b[31mevil\u001b[0m",
      },
      apps: [sharedApp("notes")],
    });
    await state("link.odd", [...LINK, "--app", "notes"], {
      columns: 60,
      script: { get: [UNLINKED, injected], put: ok(injected) },
    });
  });
});

describe("koopla daemon unlink (§5)", () => {
  const unlinked = (more: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      hub: TEAM,
      link: "ada",
      apps: ["ada-budget-sync", "ada-notes"],
      sent: 0,
      dropped: 0,
      forced: false,
      revoked: true,
      ...more,
    },
  });

  it("unlinked with events sent", async () => {
    await state("unlink.sent", ["unlink", "--yes"], {
      script: {
        get: [reconnecting({ outbox: { waiting: 3, failed: 0 } })],
        delete: unlinked({ sent: 3 }),
      },
    });
  });

  it("unlinked, asked first", async () => {
    await state("unlink.asked", ["unlink"], {
      modes: ASKED,
      script: { get: [linked()], delete: unlinked() },
      answers: ["y\r"],
    });
  });

  it("declined", async () => {
    const { exit, sent } = await sentBy(
      ["unlink"],
      { script: { get: [linked()] }, answers: ["\r"] },
      "no-color",
    );
    expect(exit).toBe(0);
    expect(sent.map((r) => r.method)).toEqual(["GET"]);
  });

  it("nothing to unlink", async () => {
    await state("unlink.nothing", ["unlink"], {
      script: { get: [UNLINKED] },
    });
  });

  it("already revoked", async () => {
    await state("unlink.revoked", ["unlink"], {
      script: {
        get: [REVOKED],
        delete: unlinked({ apps: [], revoked: false }),
      },
    });
  });

  it("E-LINK-UNREACHABLE", async () => {
    await state("unlink.unreachable", ["unlink", "--yes"], {
      script: {
        get: [reconnecting({ outbox: { waiting: 2, failed: 0 } })],
        delete: {
          status: 502,
          body: problem(
            502,
            "upstream_unreachable",
            "hub.team.dev isn't answering: connection refused",
          ),
        },
      },
    });
  });

  it("--force: W-LINK-FORCED", async () => {
    await state("unlink.forced", ["unlink", "--force", "--yes"], {
      script: {
        get: [reconnecting({ outbox: { waiting: 2, failed: 0 } })],
        delete: unlinked({ dropped: 2, forced: true, revoked: false }),
      },
    });
  });

  it("E-DAEMON-NOT-RUNNING", async () => {
    await state("unlink.not-running", ["unlink"], { running: false });
  });
});
