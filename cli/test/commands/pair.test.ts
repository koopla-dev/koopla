// koopla pair in every state of spec cli-pair §8, each in pretty, no-color
// and json (ADR-0006 §9, ADR-0016 §9). The Designer reviews the pretty
// snapshots against the pair and help artboards and the spec.
import { chmodSync, mkdirSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { CompatFinding, PausedRule } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { pair } from "../../src/commands/pair/index.js";
import type { ExecResult } from "../../src/router/index.js";
import { cleanApps, read, tempDir, write } from "../support/apps.js";
import {
  HUB,
  OLD_SECRET,
  SECRET,
  paired,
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
const npx = { npm_command: "exec" };

/** shop@2.4.1 with 3 actions and 2 events. */
const MANIFEST = {
  koopla: "0.1",
  app: "shop",
  version: "2.4.1",
  transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
  actions: {
    get_order: { input: { type: "object" }, output: { type: "object" } },
    refund_order: { input: { type: "object" }, output: { type: "object" } },
    create_discount: { input: { type: "object" }, output: { type: "object" } },
  },
  events: {
    "order.paid": { payload: { type: "object" } },
    "refund.created": { payload: { type: "object" } },
  },
};

interface AppFiles {
  readonly manifest?: object | string | null;
  readonly env?: string;
  readonly gitignore?: string;
}

/** A fresh app folder with koopla.json and the given files. */
function app(files: AppFiles = {}): () => string {
  return () => {
    const dir = tempDir();
    if (files.manifest !== null) {
      const m = files.manifest ?? MANIFEST;
      write(
        dir,
        "koopla.json",
        typeof m === "string" ? m : `${JSON.stringify(m, null, 2)}\n`,
      );
    }
    if (files.env !== undefined) write(dir, ".env.local", files.env);
    if (files.gitignore !== undefined)
      write(dir, ".gitignore", files.gitignore);
    return dir;
  };
}

/** git's answers: .env.local untracked and ignored, unless scripted. */
function git(
  answers: { readonly tracked?: number; readonly ignored?: number } = {},
): (command: string, args: readonly string[]) => ExecResult {
  return (command, args) => {
    if (command !== "git") return { exitCode: 127, output: "" };
    if (args[0] === "ls-files")
      return { exitCode: answers.tracked ?? 1, output: "" };
    return { exitCode: answers.ignored ?? 0, output: "" };
  };
}

interface State {
  /** Arguments after pair, in a terminal. */
  readonly argv?: readonly string[];
  /** Arguments after pair with --json, where nothing can be asked. */
  readonly json?: readonly string[];
  readonly answers?: readonly string[];
  readonly app?: () => string;
  readonly hub?: Readonly<Record<string, Route>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly git?: Parameters<typeof git>[0];
  readonly exec?: Invocation["exec"];
  readonly modes?: readonly ModeName[];
}

/** The pair board's session: a hub on localhost, Enter, then the code. */
const BOARD_ANSWERS = ["\r", `${CODE}\r`];
const BOARD_JSON = ["--yes", "--code", CODE];

function routes(
  hub = LOCAL,
  pairing: Route = paired({ using: 2 }),
): Record<string, Route> {
  return {
    [`${hub}/api/v1/hub`]: HUB,
    [`${hub}/api/v1/pairings`]: pairing,
  };
}

function invocation(s: State): Invocation {
  return {
    commands: [pair],
    env: { ...npx, ...s.env },
    cwd: s.app ?? app(),
    fetch: () => scriptedHub(s.hub ?? routes()).fetch,
    exec: s.exec ?? git(s.git),
    ...(s.answers === undefined ? {} : { answers: s.answers }),
  };
}

/** Snapshots one state of pair in its modes, each in a fresh app. */
async function state(name: string, s: State): Promise<void> {
  const base = invocation(s);
  const modes = s.modes ?? ["pretty", "no-color", "json"];
  const terminal = modes.filter((mode) => mode !== "json");
  if (terminal.length > 0)
    await snapshot(
      `commands/pair.${name}`,
      ["pair", ...(s.argv ?? [])],
      { ...base, answers: s.answers ?? BOARD_ANSWERS },
      terminal,
    );
  if (modes.includes("json"))
    await snapshot(
      `commands/pair.${name}`,
      ["pair", ...(s.json ?? [...(s.argv ?? []), ...BOARD_JSON])],
      base,
      ["json"],
    );
}

/** A rule shop's contract paused, with the breaking findings it uses. */
const pausedRule = (
  rule: string,
  on: string,
  call: string,
  findings: readonly (readonly [
    code: CompatFinding["code"],
    at: string,
    path: readonly string[],
    reason: string,
    fields: readonly string[],
  ])[],
): PausedRule => ({
  rule,
  on,
  call,
  findings: findings.map(([code, at, path, reason, fields]) => ({
    code,
    effect: "breaking",
    at,
    path: [...path],
    reason,
    rules: [{ rule, fields: [...fields] }],
  })),
});

const INVOICE = pausedRule(
  "invoice-on-order",
  "shop.order.paid",
  "invoicer.create_invoice",
  [
    [
      "field_removed",
      "/events/order.paid/payload",
      ["customer", "billing"],
      "removed",
      ["billTo"],
    ],
    [
      "type_changed",
      "/events/order.paid/payload",
      ["total"],
      "number → string",
      ["amount", "tax"],
    ],
  ],
);

afterAll(cleanApps);

describe("koopla pair: the board", () => {
  it("first-pair: a hub on localhost, Enter, the code, two compatible rules", async () => {
    const dir = app()();
    await state("first-pair", { app: () => dir, modes: ["pretty"] });
    expect(read(dir, ".env.local")).toBe(`KOOPLA_TOKEN=${SECRET}\n`);
    expect(statSync(join(dir, ".env.local")).mode & 0o777).toBe(0o600);
    await state("first-pair", { modes: ["no-color", "json"] });
  });

  it("sends the manifest with KOOPLA_APP_URL as transport.url, and probes first", async () => {
    const hub = scriptedHub(routes());
    const { exit } = await capture(["pair", ...BOARD_JSON, "--json"], "json", {
      ...invocation({}),
      env: { KOOPLA_APP_URL: "https://shop.example/koopla" },
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(0);
    expect(hub.requests.map((r) => [r.method, r.url, r.redirect])).toEqual([
      ["GET", `${LOCAL}/api/v1/hub`, "manual"],
      ["POST", `${LOCAL}/api/v1/pairings`, "manual"],
    ]);
    expect(hub.requests[1]?.body).toEqual({
      code: CODE,
      manifest: {
        ...MANIFEST,
        transport: { kind: "http", url: "https://shop.example/koopla" },
      },
    });
  });

  it("leaves a websocket manifest's transport alone when KOOPLA_APP_URL is set", async () => {
    const desktop = { ...MANIFEST, transport: { kind: "websocket" } };
    const hub = scriptedHub(routes());
    const { exit } = await capture(["pair", ...BOARD_JSON, "--json"], "json", {
      ...invocation({ app: app({ manifest: desktop }) }),
      env: { KOOPLA_APP_URL: "https://shop.example/koopla" },
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(0);
    expect(hub.requests[1]?.body).toEqual({ code: CODE, manifest: desktop });
  });

  it("unreachable: the help board's error, before anything is asked", async () => {
    await state("unreachable", { hub: {} });
  });
});

describe("koopla pair: finding the hub", () => {
  it("hub-flag: --hub is probed and answers the prompt", async () => {
    await state("hub-flag", {
      argv: ["--hub", "hub.acme.internal/"],
      answers: [`${CODE}\r`],
      hub: routes("https://hub.acme.internal"),
    });
  });

  it("koopla-hub-env: KOOPLA_HUB in the environment", async () => {
    await state("koopla-hub-env", {
      env: { KOOPLA_HUB: "https://hub.acme.internal" },
      hub: routes("https://hub.acme.internal"),
    });
  });

  it("koopla-hub-env-file: KOOPLA_HUB in .env.local", async () => {
    await state("koopla-hub-env-file", {
      app: app({ env: "KOOPLA_HUB=https://hub.acme.internal\n" }),
      hub: routes("https://hub.acme.internal"),
    });
  });

  it("typed-hub: an answer that differs is probed", async () => {
    await state("typed-hub", {
      answers: ["hub.acme.internal\r", `${CODE}\r`],
      json: ["--hub", "hub.acme.internal", "--code", CODE],
      hub: { ...routes(), ...routes("https://hub.acme.internal") },
    });
  });

  it("typed-hub-invalid: asked again in place", async () => {
    await state("typed-hub-invalid", {
      answers: ["hub.acme.internal?x=1\r", "\r", `${CODE}\r`],
      modes: ["pretty", "no-color"],
    });
  });

  it("typed-hub-unreachable: the typed answer doesn't answer", async () => {
    await state("typed-hub-unreachable", {
      answers: ["hub.acme.internal\r"],
      json: ["--yes", "--hub", "hub.acme.internal", "--code", CODE],
      hub: routes(),
    });
  });

  it("plain-http: W-PLAIN-HTTP before the code is asked", async () => {
    await state("plain-http", {
      env: { KOOPLA_HUB: "http://hub.lan:7400" },
      hub: routes("http://hub.lan:7400"),
    });
  });
});

describe("koopla pair: an unreachable hub, per reason and source", () => {
  for (const reason of ["dns", "tls", "timeout"] as const) {
    it(`unreachable-${reason}`, async () => {
      await state(`unreachable-${reason}`, {
        hub: { [`${LOCAL}/api/v1/hub`]: { fail: reason } },
      });
    });
  }

  it("unreachable-env: KOOPLA_HUB points at nothing; no fallback to localhost", async () => {
    const hub = scriptedHub(routes());
    await state("unreachable-env", {
      env: { KOOPLA_HUB: "https://hub.acme.internal" },
      hub: routes(),
    });
    const { exit } = await capture(["pair", "--json"], "json", {
      ...invocation({ env: { KOOPLA_HUB: "https://hub.acme.internal" } }),
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(3);
    expect(hub.requests.map((r) => r.url)).toEqual([
      "https://hub.acme.internal/api/v1/hub",
    ]);
  });

  it("unreachable-env-file: KOOPLA_HUB in .env.local points at nothing", async () => {
    await state("unreachable-env-file", {
      app: app({ env: "KOOPLA_HUB=https://hub.acme.internal\n" }),
    });
  });

  it("unreachable-flag-remote: --hub somewhere else", async () => {
    await state("unreachable-flag-remote", {
      argv: ["--hub", "https://hub.acme.internal"],
      hub: {},
    });
  });

  it("unreachable-flag-local: --hub on this machine", async () => {
    await state("unreachable-flag-local", {
      argv: ["--hub", "localhost:7500"],
      hub: {},
    });
  });

  it("exchange-timeout: the code may be spent", async () => {
    await state("exchange-timeout", {
      hub: routes(LOCAL, { fail: "timeout" }),
    });
  });
});

describe("koopla pair: rules", () => {
  it("no-rules", async () => {
    await state("no-rules", { hub: routes(LOCAL, paired({ using: 0 })) });
  });

  it("one-rule", async () => {
    await state("one-rule", { hub: routes(LOCAL, paired({ using: 1 })) });
  });

  it("rule-paused: the token is saved, then E-RULES-INCOMPATIBLE", async () => {
    const dir = app()();
    await state("rule-paused", {
      app: () => dir,
      hub: routes(LOCAL, paired({ using: 2, paused: [INVOICE] })),
      modes: ["pretty"],
    });
    expect(read(dir, ".env.local")).toBe(`KOOPLA_TOKEN=${SECRET}\n`);
    await state("rule-paused", {
      hub: routes(LOCAL, paired({ using: 2, paused: [INVOICE] })),
      modes: ["no-color", "json"],
    });
  });

  it("rules-paused-several: an event, an action and fields", async () => {
    await state("rules-paused-several", {
      hub: routes(
        LOCAL,
        paired({
          using: 5,
          paused: [
            INVOICE,
            pausedRule(
              "mail-on-refund",
              "shop.refund.created",
              "mailer.send_email",
              [["event_removed", "/events/refund.created", [], "removed", []]],
            ),
            pausedRule("restock", "warehouse.item.returned", "shop.restock", [
              [
                "required_added",
                "/actions/restock/input",
                ["reason"],
                "now required",
                [],
              ],
              [
                "type_changed",
                "/actions/restock/input",
                ["qty"],
                "string → integer",
                ["qty"],
              ],
            ]),
          ],
        }),
      ),
    });
  });
});

describe("koopla pair: the token", () => {
  it("re-pair: replaces the token in place and names the old one", async () => {
    const dir = app({
      env: `# shop\r\nexport KOOPLA_TOKEN = ${OLD_SECRET}\r\nOTHER=1\r\n`,
    })();
    await state("re-pair", { app: () => dir, modes: ["pretty"] });
    expect(read(dir, ".env.local")).toBe(
      `# shop\r\nexport KOOPLA_TOKEN=${SECRET}\r\nOTHER=1\r\n`,
    );
    await state("re-pair", {
      app: app({ env: `KOOPLA_TOKEN=${OLD_SECRET}\n` }),
      modes: ["no-color", "json"],
    });
  });

  it("re-pair-not-app-token", async () => {
    await state("re-pair-not-app-token", {
      app: app({ env: "KOOPLA_TOKEN=changeme" }),
    });
  });

  it("env-shadowed: both variables in the environment", async () => {
    await state("env-shadowed", {
      app: app({ env: `KOOPLA_TOKEN=${OLD_SECRET}\n` }),
      argv: ["--hub", "https://hub.acme.internal"],
      answers: [`${CODE}\r`],
      env: { KOOPLA_TOKEN: "kpl_live_from_env", KOOPLA_HUB: LOCAL },
      hub: routes("https://hub.acme.internal"),
    });
  });

  it("gitignore-added", async () => {
    const dir = app({ gitignore: "node_modules" })();
    await state("gitignore-added", {
      app: () => dir,
      git: { ignored: 1 },
      modes: ["pretty"],
    });
    expect(read(dir, ".gitignore")).toBe("node_modules\n.env.local\n");
    await state("gitignore-added", {
      app: app({ gitignore: "node_modules\n" }),
      git: { ignored: 1 },
      modes: ["no-color", "json"],
    });
  });

  it("gitignore-created: outside a repository", async () => {
    const dir = app()();
    await state("gitignore-created", {
      app: () => dir,
      git: { tracked: 128, ignored: 128 },
      modes: ["pretty"],
    });
    expect(read(dir, ".gitignore")).toBe(".env.local\n");
    await state("gitignore-created", {
      git: { tracked: 128 },
      modes: ["no-color", "json"],
    });
  });

  it("hub-written: KOOPLA_HUB too, for a hub that isn't the default", async () => {
    const dir = app({ env: "DEBUG=1" })();
    await state("hub-written", {
      app: () => dir,
      argv: ["--hub", "https://acme.dev/koopla/"],
      answers: [`${CODE}\r`],
      hub: routes("https://acme.dev/koopla"),
      modes: ["pretty"],
    });
    expect(read(dir, ".env.local")).toBe(
      `DEBUG=1\nKOOPLA_TOKEN=${SECRET}\nKOOPLA_HUB=https://acme.dev/koopla\n`,
    );
    await state("hub-written", {
      argv: ["--hub", "https://acme.dev/koopla/"],
      answers: [`${CODE}\r`],
      hub: routes("https://acme.dev/koopla"),
      modes: ["no-color", "json"],
    });
  });

  it("writes through a symlink", async () => {
    const dir = app()();
    write(dir, "secrets/env", "A=1\n");
    symlinkSync(join(dir, "secrets/env"), join(dir, ".env.local"));
    const { exit } = await capture(["pair", ...BOARD_JSON, "--json"], "json", {
      ...invocation({}),
      cwd: () => dir,
    });
    expect(exit).toBe(0);
    expect(read(dir, "secrets/env")).toBe(`A=1\nKOOPLA_TOKEN=${SECRET}\n`);
  });
});

describe("koopla pair: flags and prompts", () => {
  it("yes-code-no-tty: --yes --code without a terminal", async () => {
    await state("yes-code-no-tty", {
      argv: ["--yes", "--code", "kpl 7q4 m2x"],
      modes: ["piped"],
    });
  });

  it("needs-answer: no terminal, no --yes", async () => {
    await state("needs-answer", {
      argv: [],
      json: [],
      modes: ["piped", "json"],
    });
  });

  it("needs-answer-code: --yes doesn't answer the code", async () => {
    await state("needs-answer-code", {
      argv: ["--yes"],
      json: ["--yes"],
      modes: ["piped", "json"],
    });
  });

  it("code-invalid-in-place: asked again, no attempt spent", async () => {
    const hub = scriptedHub(routes());
    await state("code-invalid-in-place", {
      answers: ["\r", "KPL-7Q4\r", `${CODE}\r`],
      modes: ["pretty", "no-color"],
    });
    await capture(["pair", "--code", "KPL-7Q4"], "json", {
      ...invocation({}),
      fetch: () => hub.fetch,
    });
    expect(hub.requests).toEqual([]);
  });

  it("bad-code-flag", async () => {
    await state("bad-code-flag", {
      argv: ["--code", "KPL-7Q4"],
      json: ["--code", "KPL-7Q4"],
    });
  });

  it("bad-hub-flag", async () => {
    await state("bad-hub-flag", {
      argv: ["--hub", "hub.acme.internal?x=1"],
      json: ["--hub", "hub.acme.internal?x=1"],
    });
  });

  it("help", async () => {
    await snapshot("commands/pair.help", ["pair", "--help"], invocation({}), [
      "pretty",
      "no-color",
      "json",
    ]);
  });

  it("hub-name-injection: the hub's name is cleaned", async () => {
    await state("hub-name-injection", {
      hub: routes(LOCAL, paired({ name: "evil\u001b[31m\u0007hub" })),
    });
  });

  it("long-hub: a long address wraps and is never cut", async () => {
    const hub =
      "https://koopla-hub.internal.platform.acme-corporation.example/eu-west-1/koopla";
    await state("long-hub", {
      argv: ["--hub", hub],
      answers: [`${CODE}\r`],
      hub: routes(hub),
      modes: ["pretty"],
    });
  });
});

describe("koopla pair: errors", () => {
  const hubProblem = (body: ReturnType<typeof problem>, headers = {}) =>
    routes(LOCAL, { status: body.status, body, headers });

  it("manifest-missing", async () => {
    await state("manifest-missing", { app: app({ manifest: null }) });
  });

  it("manifest-local-invalid", async () => {
    await state("manifest-local-invalid", {
      app: app({ manifest: { ...MANIFEST, version: "two" } }),
    });
  });

  it("manifest-yaml", async () => {
    const dir = tempDir();
    write(dir, "koopla.yaml", "app: shop\n");
    await state("manifest-yaml", { app: () => dir });
  });

  it("not-a-hub", async () => {
    await state("not-a-hub", {
      hub: { [`${LOCAL}/api/v1/hub`]: { status: 200, body: "<html>" } },
    });
  });

  it("not-a-hub-redirect: never followed", async () => {
    await state("not-a-hub-redirect", {
      hub: {
        [`${LOCAL}/api/v1/hub`]: {
          status: 302,
          headers: { location: "/login" },
        },
      },
    });
  });

  it("code-invalid", async () => {
    await state("code-invalid", {
      hub: hubProblem(problem(400, "pairing_code_invalid", "Check the code.")),
    });
  });

  it("code-expired", async () => {
    await state("code-expired", {
      hub: hubProblem(
        problem(410, "pairing_code_expired", "A code works for 10 minutes."),
      ),
    });
  });

  it("code-used", async () => {
    await state("code-used", {
      hub: hubProblem(problem(410, "pairing_code_used", "A code works once.")),
    });
  });

  it("too-many-attempts", async () => {
    await state("too-many-attempts", {
      hub: hubProblem(
        problem(429, "too_many_attempts", "Try again in 42 seconds."),
        { "retry-after": "42" },
      ),
    });
  });

  it("scope-missing", async () => {
    await state("scope-missing", {
      hub: hubProblem(
        problem(
          403,
          "forbidden",
          "This token lacks the events:publish scope.",
          {
            scope: "events:publish",
          },
        ),
      ),
    });
  });

  it("version-conflict", async () => {
    await state("version-conflict", {
      hub: hubProblem(
        problem(409, "version_conflict", "Published versions can't change.", {
          app: "shop",
          version: "2.4.1",
        }),
      ),
    });
  });

  it("manifest-invalid: the hub refused it", async () => {
    await state("manifest-invalid", {
      hub: hubProblem(
        problem(422, "manifest_invalid", "The manifest breaks the spec.", {
          problems: [
            {
              code: "schema",
              at: "/actions/refund_order/input",
              message: "must be a schema",
            },
          ],
        }),
      ),
    });
  });

  it("hub-error", async () => {
    await state("hub-error", {
      hub: hubProblem(
        problem(500, "internal", "The hub could not complete the request."),
      ),
    });
  });

  it("env-file-tracked: before the code is spent", async () => {
    const hub = scriptedHub(routes());
    await state("env-file-tracked", { git: { tracked: 0 } });
    await capture(["pair", ...BOARD_JSON], "json", {
      ...invocation({ git: { tracked: 0 } }),
      fetch: () => hub.fetch,
    });
    expect(hub.requests).toEqual([]);
  });

  it("file-unwritable: .env.local is a folder", async () => {
    await state("file-unwritable", {
      app: () => {
        const dir = app()();
        mkdirSync(join(dir, ".env.local"));
        return dir;
      },
    });
  });

  it("file-unwritable-spent: the write fails after the exchange", async () => {
    // The folder turns read-only while the code is exchanged.
    const dirs: string[] = [];
    const pairing = paired({ using: 2 });
    try {
      await state("file-unwritable-spent", {
        app: () => {
          const dir = app()();
          dirs.push(dir);
          return dir;
        },
        hub: routes(LOCAL, (request) => {
          for (const dir of dirs) chmodSync(dir, 0o555);
          return pairing(request);
        }),
      });
    } finally {
      for (const dir of dirs) chmodSync(dir, 0o755);
    }
  });
});
