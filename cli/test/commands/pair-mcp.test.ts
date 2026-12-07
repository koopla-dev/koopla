// koopla pair --mcp in every state of spec cli-pair §9, each in pretty,
// no-color and json (ADR-0025 §7, §9). The Designer reviews the pretty
// snapshots against the spec.
import { readdirSync } from "node:fs";
import type { Pairing, PausedRule } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { pair } from "../../src/commands/pair/index.js";
import { parseServer, suggestedApp } from "../../src/commands/pair/server.js";
import { cleanApps, tempDir, write } from "../support/apps.js";
import {
  HUB,
  pairedMcp,
  problem,
  scriptedHub,
  type Route,
} from "../support/hub.js";
import {
  capture,
  snapshot,
  type Invocation,
  type ModeName,
} from "../support/modes.js";

const LOCAL = "http://localhost:7400";
const CODE = "KPL-7Q4-M2X";
const SERVER = "https://mailer.acme.internal/mcp";
const npx = { npm_command: "exec" };

interface State {
  /** The server's address, --mcp's value. */
  readonly server?: string;
  /** Arguments after pair --mcp <server>, in a terminal. */
  readonly argv?: readonly string[];
  /** Arguments after pair --mcp <server> with --json. */
  readonly json?: readonly string[];
  readonly answers?: readonly string[];
  readonly pairing?: Route;
  readonly hub?: Readonly<Record<string, Route>>;
  readonly cwd?: () => string;
  readonly modes?: readonly ModeName[];
}

/** Enter for the hub, Enter for the suggested app id, then the code. */
const ANSWERS = ["\r", "\r", `${CODE}\r`];
const JSON_ANSWERS = ["--yes", "--code", CODE];

function routes(pairing: Route = pairedMcp()): Record<string, Route> {
  return {
    [`${LOCAL}/api/v1/hub`]: HUB,
    [`${LOCAL}/api/v1/pairings`]: pairing,
  };
}

function invocation(s: State): Invocation {
  return {
    commands: [pair],
    env: npx,
    cwd: s.cwd ?? tempDir,
    fetch: () => scriptedHub(s.hub ?? routes(s.pairing)).fetch,
    exec: () => {
      throw new Error("pair --mcp asks git nothing");
    },
  };
}

/** Snapshots one state of pair --mcp in its modes, each in a fresh folder. */
async function state(name: string, s: State): Promise<void> {
  const base = invocation(s);
  const head = ["pair", "--mcp", s.server ?? SERVER];
  const modes = s.modes ?? ["pretty", "no-color", "json"];
  const terminal = modes.filter((mode) => mode !== "json");
  if (terminal.length > 0)
    await snapshot(
      `commands/pair.${name}`,
      [...head, ...(s.argv ?? [])],
      { ...base, answers: s.answers ?? ANSWERS },
      terminal,
    );
  if (modes.includes("json"))
    await snapshot(
      `commands/pair.${name}`,
      [...head, ...(s.json ?? [...(s.argv ?? []), ...JSON_ANSWERS])],
      base,
      ["json"],
    );
}

const RECEIPT: PausedRule = {
  rule: "receipt-on-order",
  on: "shop.order.paid",
  call: "mailer.send_receipt",
  findings: [
    {
      code: "action_removed",
      effect: "breaking",
      at: "/actions/send_receipt",
      path: [],
      reason: "removed",
      rules: [{ rule: "receipt-on-order", fields: [] }],
    },
  ],
};

const SKIPPED = {
  tool: "2fa-verify",
  code: "name_invalid",
  message: '"2fa-verify" becomes "2fa_verify", which starts with a digit',
} as const;

const RELAXED = {
  tool: "send_email",
  at: "/actions/send_email/input/properties/to/pattern",
  message: 'must be a portable pattern: "(?!" at character 2 is a lookahead',
} as const;

const hubProblem = (body: ReturnType<typeof problem>) =>
  routes({ status: body.status, body });

afterAll(cleanApps);

describe("koopla pair --mcp: pairing", () => {
  it("mcp-first-pair: sends the app id and the address, writes no file", async () => {
    const dir = tempDir();
    write(dir, ".env.local", "OTHER=1\n");
    const hub = scriptedHub(routes());
    const { exit } = await capture(
      ["pair", "--mcp", SERVER, ...JSON_ANSWERS, "--json"],
      "json",
      { ...invocation({}), cwd: () => dir, fetch: () => hub.fetch },
    );
    expect(exit).toBe(0);
    expect(hub.requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", `${LOCAL}/api/v1/hub`],
      ["POST", `${LOCAL}/api/v1/pairings`],
    ]);
    expect(hub.requests[1]?.body).toEqual({
      code: CODE,
      mcp: { app: "mailer", url: SERVER },
    });
    expect(readdirSync(dir)).toEqual([".env.local"]);
    await state("mcp-first-pair", {});
  });

  it("mcp-unchanged: a re-pair whose tools give the current version", async () => {
    await state("mcp-unchanged", {
      pairing: pairedMcp({ outcome: "unchanged", using: 1 }),
    });
  });

  it("mcp-skipped-tool: one warning per tool, with the hub's why", async () => {
    await state("mcp-skipped-tool", {
      pairing: pairedMcp({ skipped: [SKIPPED] }),
    });
  });

  it("mcp-relaxed-pattern: where the pattern was, and the checker's why", async () => {
    await state("mcp-relaxed-pattern", {
      pairing: pairedMcp({ relaxed: [RELAXED] }),
    });
  });

  it("mcp-skipped-and-relaxed: several of each, one fix line per kind", async () => {
    await state("mcp-skipped-and-relaxed", {
      pairing: pairedMcp({
        actions: 1,
        skipped: [
          SKIPPED,
          {
            tool: "files.read",
            code: "unresolved_ref",
            message: `inputSchema's $ref "#/$defs/Path" names nothing in it`,
          },
        ],
        relaxed: [
          RELAXED,
          {
            tool: "send_email",
            at: "/schemas/send_email_Handle/pattern",
            message:
              'must be a portable pattern: "(?i)" at character 2 is a flag group',
          },
        ],
      }),
      modes: ["pretty", "no-color"],
    });
  });

  it("mcp-rule-paused: a removed tool pauses the rule that calls it", async () => {
    await state("mcp-rule-paused", {
      pairing: pairedMcp({
        actions: 1,
        version: "2.0.0",
        previous: "1.0.0",
        using: 1,
        paused: [RECEIPT],
      }),
    });
  });
});

describe("koopla pair --mcp: the app id", () => {
  it("mcp-app-flag: --app answers it", async () => {
    await state("mcp-app-flag", {
      argv: ["--app", "mailer-eu"],
      answers: ["\r", `${CODE}\r`],
    });
  });

  it("mcp-no-default: an address whose host suggests none", async () => {
    await state("mcp-no-default", {
      server: "http://127.0.0.1:4101/mcp",
      answers: ["\r", "mailer\r", `${CODE}\r`],
      json: ["--yes", "--app", "mailer", "--code", CODE],
    });
  });

  it("mcp-needs-app: no default and no --app, without a terminal", async () => {
    await state("mcp-needs-app", {
      server: "http://127.0.0.1:4101/mcp",
      argv: ["--yes", "--code", CODE],
      json: ["--yes", "--code", CODE],
      modes: ["piped", "json"],
    });
  });

  it("mcp-app-invalid-in-place: asked again, nothing sent", async () => {
    await state("mcp-app-invalid-in-place", {
      answers: ["\r", "Mailer\r", "\r", `${CODE}\r`],
      modes: ["pretty", "no-color"],
    });
  });

  it("mcp-bad-app-flag", async () => {
    const hub = scriptedHub(routes());
    await state("mcp-bad-app-flag", {
      argv: ["--app", "Mailer"],
      json: ["--app", "Mailer"],
    });
    await capture(["pair", "--mcp", SERVER, "--app", "Mailer"], "json", {
      ...invocation({}),
      fetch: () => hub.fetch,
    });
    expect(hub.requests).toEqual([]);
  });

  it("app-without-mcp: --app names only an MCP server", async () => {
    await snapshot(
      "commands/pair.app-without-mcp",
      ["pair", "--app", "mailer"],
      invocation({}),
      ["pretty", "no-color", "json"],
    );
  });

  it.each([
    ["https://mailer.acme.internal/mcp", "mailer"],
    ["https://docs-search.example.com", "docs-search"],
    ["http://mailer:4101/mcp", "mailer"],
    ["http://localhost:4101/mcp", undefined],
    ["https://mcp.acme.com/mailer", undefined],
    ["https://api.acme.com/mcp", undefined],
    ["https://www.acme.com/mcp", undefined],
    ["http://127.0.0.1:4101/mcp", undefined],
    ["http://[::1]:4101/mcp", undefined],
    ["https://mail_er.acme.com/mcp", undefined],
    ["https://a--b.acme.com/mcp", undefined],
    [`https://${"m".repeat(64)}.acme.com/mcp`, undefined],
  ])("suggests an app id for %s: %s", (server, app) => {
    expect(suggestedApp(server)).toBe(app);
  });
});

describe("koopla pair --mcp: the address", () => {
  it.each([
    [SERVER, { ok: true, url: SERVER }],
    [
      "http://127.0.0.1:4101/mcp",
      { ok: true, url: "http://127.0.0.1:4101/mcp" },
    ],
    [" https://Mailer.Acme.Internal/mcp ", { ok: true, url: SERVER }],
    [
      "https://mailer.acme.internal/mcp?v=2",
      { ok: true, url: `${SERVER}?v=2` },
    ],
    ["mailer.acme.internal/mcp", { ok: false, problem: "scheme" }],
    ["npx -y @acme/mailer-mcp", { ok: false, problem: "scheme" }],
    ["file:///opt/mailer/main.js", { ok: false, problem: "scheme" }],
    ["ws://mailer.acme.internal/mcp", { ok: false, problem: "scheme" }],
    ["https://mailer.acme.internal/m cp", { ok: false, problem: "scheme" }],
    [
      "https://me:secret@mailer.acme.internal/mcp",
      { ok: false, problem: "credentials" },
    ],
    [`${SERVER}#tools`, { ok: false, problem: "fragment" }],
  ])("parses %j", (input, parsed) => {
    expect(parseServer(input)).toEqual(parsed);
  });

  it("mcp-bad-address: a command, which goes in the hub's MCP config", async () => {
    const hub = scriptedHub(routes());
    await state("mcp-bad-address", {
      server: "npx -y @acme/mailer-mcp",
      json: [],
    });
    await capture(["pair", "--mcp", "npx mailer"], "json", {
      ...invocation({}),
      fetch: () => hub.fetch,
    });
    expect(hub.requests).toEqual([]);
  });

  it("mcp-bad-address-credentials", async () => {
    await state("mcp-bad-address-credentials", {
      server: "https://me@mailer.acme.internal/mcp",
      json: [],
    });
  });
});

describe("koopla pair --mcp: errors", () => {
  it("mcp-unreachable: the hub can't list the tools; the code isn't spent", async () => {
    await state("mcp-unreachable", {
      hub: hubProblem(
        problem(
          502,
          "mcp_unreachable",
          "The server didn't answer within 10 seconds",
        ),
      ),
    });
  });

  it("mcp-unreachable-http: plain HTTP to another host", async () => {
    await state("mcp-unreachable-http", {
      server: "http://mailer.lan:4101/mcp",
      hub: hubProblem(
        problem(
          502,
          "mcp_unreachable",
          "The hub doesn't call plain HTTP on mailer.lan, which isn't loopback.",
        ),
      ),
    });
  });

  it("mcp-app-managed: the hub's MCP config declares the app", async () => {
    await state("mcp-app-managed", {
      hub: hubProblem(
        problem(409, "app_managed", "mailer is declared in the MCP config."),
      ),
    });
  });

  it("mcp-code-expired: the new code's try pairs the server again", async () => {
    await state("mcp-code-expired", {
      hub: hubProblem(
        problem(410, "pairing_code_expired", "A code works for 10 minutes."),
      ),
    });
  });

  it("mcp-scope-missing: the code doesn't grant actions:serve", async () => {
    await state("mcp-scope-missing", {
      hub: hubProblem(
        problem(403, "forbidden", "This code lacks the actions:serve scope.", {
          scope: "actions:serve",
        }),
      ),
    });
  });

  it("mcp-request-invalid: pairing_request_invalid is E-HUB-ERROR", async () => {
    await state("mcp-request-invalid", {
      hub: hubProblem(
        problem(
          422,
          "pairing_request_invalid",
          "The request breaks the spec.",
          {
            problems: [
              { code: "schema", at: "/mcp/url", message: "must match pattern" },
            ],
          },
        ),
      ),
    });
  });

  it("mcp-exchange-timeout: the code may be spent; run it again with --app", async () => {
    await state("mcp-exchange-timeout", { pairing: { fail: "timeout" } });
  });

  it("mcp-wrong-form: a 201 without the sync is E-HUB-ERROR", async () => {
    await state("mcp-wrong-form", {
      hub: routes((request) => {
        const answer = pairedMcp()(request) as { body: Pairing };
        const body: Pairing = {
          ...answer.body,
          secret: `kpl_live_${"0".repeat(64)}`,
        };
        delete body.mcp;
        return { status: 201, body };
      }),
      modes: ["json"],
    });
  });
});
