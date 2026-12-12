// koopla pair --mcp with a server that needs a bearer token, in every state
// of spec cli-pair §9.7 (ADR-0030 §8). Every state runs with the sentinel
// token, and no write in any mode may contain it (§9.7.7).
import { readdirSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import {
  BEARER_MAX,
  bearerProblem,
  pipedBearer,
} from "../../src/commands/pair/bearer.js";
import { pair } from "../../src/commands/pair/index.js";
import { CancelledError, readPiped } from "../../src/kit/index.js";
import { cleanApps, tempDir } from "../support/apps.js";
import { CTRL_C } from "../support/host.js";
import {
  HUB,
  pairedMcp,
  problem,
  scriptedHub,
  type Answer,
  type Request,
  type Route,
} from "../support/hub.js";
import {
  capture,
  snapshot,
  type Invocation,
  type ModeName,
} from "../support/modes.js";

const LOCAL = "http://localhost:7400";
const LAN = "http://hub.lan:7400";
const CODE = "KPL-7Q4-M2X";
const SERVER = "https://mailer.acme.internal/mcp";
const SENTINEL = "mcp-sentinel-7f3c9a";
/** Another token the server refuses, which contains the sentinel too. */
const WRONG = `${SENTINEL}-old`;
const npx = { npm_command: "exec" };
const SNAPSHOTS = new URL("../__snapshots__/commands/", import.meta.url);

/** Enter for the hub, Enter for the suggested app id, then the code. */
const ANSWERS = ["\r", "\r", `${CODE}\r`];
const STDIN = ["--yes", "--code", CODE, "--bearer-stdin"];

const UNAUTHORIZED = "The server answered 401 Unauthorized";

/** mcp_unreachable with a reason, as ADR-0030 §6's hub answers it. */
function unreachable(
  reason: "authorization" | "authorization_refused" | "timeout",
  detail = UNAUTHORIZED,
): Answer {
  return {
    status: 502,
    body: problem(502, "mcp_unreachable", detail, { reason }),
  };
}

/**
 * A server behind the hub that wants SENTINEL: no token is authorization,
 * another one authorization_refused. then: the answer to the right token.
 */
function wantsToken(then: Route = pairedMcp()): Route {
  return (request: Request) => {
    const { bearer } = (request.body as { mcp: { bearer?: string } }).mcp;
    if (bearer === undefined) return unreachable("authorization");
    if (bearer !== SENTINEL) return unreachable("authorization_refused");
    return typeof then === "function" ? then(request) : then;
  };
}

function routes(
  pairing: Route = wantsToken(),
  hub = LOCAL,
): Record<string, Route> {
  return {
    [`${hub}/api/v1/hub`]: HUB,
    [`${hub}/api/v1/pairings`]: pairing,
  };
}

interface State {
  /** Arguments after pair --mcp <server>. */
  readonly argv?: readonly string[];
  /** Arguments after pair --mcp <server> with --json; argv by default. */
  readonly json?: readonly string[];
  readonly answers?: readonly string[];
  readonly piped?: string;
  readonly hub?: Readonly<Record<string, Route>>;
  readonly env?: Readonly<Record<string, string>>;
  /** The whole argv, for a state that isn't pair --mcp. */
  readonly command?: readonly string[];
  readonly modes?: readonly ModeName[];
}

function invocation(s: State): Invocation {
  return {
    commands: [pair],
    env: { ...npx, ...s.env },
    cwd: tempDir,
    fetch: () => scriptedHub(s.hub ?? routes()).fetch,
    exec: () => {
      throw new Error("pair --mcp asks git nothing");
    },
    secret: SENTINEL,
    ...(s.piped === undefined ? {} : { piped: s.piped }),
    ...(s.answers === undefined ? {} : { answers: s.answers }),
  };
}

/** Snapshots one state in its modes, each in a fresh folder. */
async function state(name: string, s: State): Promise<void> {
  const base = invocation(s);
  const head = s.command ?? ["pair", "--mcp", SERVER];
  const modes = s.modes ?? ["pretty", "no-color", "json"];
  const others = modes.filter((mode) => mode !== "json");
  if (others.length > 0)
    await snapshot(
      `commands/pair.${name}`,
      [...head, ...(s.argv ?? [])],
      base,
      others,
    );
  if (modes.includes("json"))
    await snapshot(
      `commands/pair.${name}`,
      [...head, ...(s.json ?? s.argv ?? [])],
      base,
      ["json"],
    );
}

/** The prompt states: a terminal only (§9.7.7). */
const PROMPT: readonly ModeName[] = ["pretty", "no-color"];

afterAll(cleanApps);

describe("koopla pair --mcp: the bearer token prompt", () => {
  it("mcp-bearer-prompt: asks once the hub says so, and resends the same code", async () => {
    const hub = scriptedHub(routes());
    const { exit } = await capture(["pair", "--mcp", SERVER], "pretty", {
      ...invocation({}),
      answers: [...ANSWERS, `${SENTINEL}\r`],
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(0);
    const sent = hub.requests
      .filter((r) => r.url.endsWith("/pairings"))
      .map((r) => r.body);
    expect(sent).toEqual([
      { code: CODE, mcp: { app: "mailer", url: SERVER } },
      { code: CODE, mcp: { app: "mailer", url: SERVER, bearer: SENTINEL } },
    ]);
    await state("mcp-bearer-prompt", {
      answers: [...ANSWERS, `${SENTINEL}\r`],
      modes: PROMPT,
    });
  });

  it("mcp-bearer-refused-in-place: asked again, the same code sent each time", async () => {
    const hub = scriptedHub(routes());
    await capture(["pair", "--mcp", SERVER], "pretty", {
      ...invocation({}),
      answers: [...ANSWERS, `${WRONG}\r`, `${SENTINEL}\r`],
      fetch: () => hub.fetch,
    });
    expect(
      hub.requests
        .filter((r) => r.url.endsWith("/pairings"))
        .map((r) => (r.body as { code: string }).code),
    ).toEqual([CODE, CODE, CODE]);
    await state("mcp-bearer-refused-in-place", {
      answers: [...ANSWERS, `${WRONG}\r`, `${SENTINEL}\r`],
      modes: PROMPT,
    });
  });

  it.each([
    ["empty", "\r"],
    ["prefixed", `Bearer ${SENTINEL}\r`],
    ["invalid", `${SENTINEL} x\r`],
    ["too-long", `${SENTINEL}${"x".repeat(BEARER_MAX)}\r`],
  ])(
    "mcp-bearer-%s-in-place: refused locally, nothing sent",
    async (name, answer) => {
      const hub = scriptedHub(routes());
      await capture(["pair", "--mcp", SERVER], "pretty", {
        ...invocation({}),
        answers: [...ANSWERS, answer, `${SENTINEL}\r`],
        fetch: () => hub.fetch,
      });
      expect(
        hub.requests.filter((r) => r.url.endsWith("/pairings")),
      ).toHaveLength(2);
      await state(`mcp-bearer-${name}-in-place`, {
        answers: [...ANSWERS, answer, `${SENTINEL}\r`],
        modes: PROMPT,
      });
    },
    // The too-long answer replays 4,097 keystrokes per mode, which takes
    // past the default 5 s on a loaded machine.
    20_000,
  );

  it("mcp-bearer-plain-http: W-PLAIN-HTTP after the aside, once", async () => {
    await state("mcp-bearer-plain-http", {
      env: { KOOPLA_HUB: LAN },
      hub: routes(wantsToken(), LAN),
      answers: [...ANSWERS, `${WRONG}\r`, `${SENTINEL}\r`],
      modes: PROMPT,
    });
  });

  it("mcp-bearer-then-unreachable: any other reason ends the run", async () => {
    await state("mcp-bearer-then-unreachable", {
      hub: routes(
        wantsToken(
          unreachable("timeout", "The server didn't answer within 10 seconds"),
        ),
      ),
      answers: [...ANSWERS, `${SENTINEL}\r`],
      modes: PROMPT,
    });
  });

  it("mcp-bearer-ctrl-c: prints nothing and exits 130", async () => {
    await state("mcp-bearer-ctrl-c", {
      answers: [...ANSWERS, CTRL_C],
      modes: PROMPT,
    });
  });
});

describe("koopla pair --mcp --bearer-stdin", () => {
  it("mcp-bearer-stdin: sent with the first request, one line break dropped", async () => {
    const hub = scriptedHub(routes());
    const { exit } = await capture(
      ["pair", "--mcp", SERVER, ...STDIN],
      "json",
      {
        ...invocation({}),
        piped: `${SENTINEL}\n`,
        fetch: () => hub.fetch,
      },
    );
    expect(exit).toBe(0);
    expect(
      hub.requests
        .filter((r) => r.url.endsWith("/pairings"))
        .map((r) => r.body),
    ).toEqual([
      { code: CODE, mcp: { app: "mailer", url: SERVER, bearer: SENTINEL } },
    ]);
    await state("mcp-bearer-stdin", { argv: STDIN, piped: `${SENTINEL}\n` });
  });

  it("mcp-bearer-stdin-not-needed: a server that needs none still stores it", async () => {
    await state("mcp-bearer-stdin-not-needed", {
      argv: STDIN,
      piped: SENTINEL,
      hub: routes(pairedMcp()),
    });
  });

  it("mcp-bearer-stdin-plain-http: W-PLAIN-HTTP after Hub address", async () => {
    await state("mcp-bearer-stdin-plain-http", {
      argv: STDIN,
      piped: SENTINEL,
      env: { KOOPLA_HUB: LAN },
      hub: routes(wantsToken(), LAN),
    });
  });

  it("mcp-bearer-stdin-refused: E-MCP-AUTHORIZATION, the code unspent", async () => {
    await state("mcp-bearer-stdin-refused", { argv: STDIN, piped: WRONG });
  });

  it("mcp-bearer-stdin-without-mcp: an app's pairing sends no token", async () => {
    await state("mcp-bearer-stdin-without-mcp", {
      command: ["pair", "--bearer-stdin"],
      piped: SENTINEL,
    });
  });

  it("mcp-bearer-stdin-tty: nothing piped, nothing sent", async () => {
    const hub = scriptedHub(routes());
    await capture(["pair", "--mcp", SERVER, ...STDIN], "pretty", {
      ...invocation({}),
      fetch: () => hub.fetch,
    });
    expect(hub.requests).toEqual([]);
    await state("mcp-bearer-stdin-tty", {
      argv: ["--app", "mailer", "--code", CODE, "--bearer-stdin"],
      modes: PROMPT,
    });
  });

  it.each([
    ["empty", "\n"],
    ["prefixed", `Bearer ${SENTINEL}\n`],
    ["invalid", `${SENTINEL} x\n`],
  ])(
    "mcp-bearer-stdin-%s: local, exit 2, nothing sent",
    async (name, piped) => {
      const hub = scriptedHub(routes());
      const { exit } = await capture(
        ["pair", "--mcp", SERVER, ...STDIN],
        "json",
        { ...invocation({}), piped, fetch: () => hub.fetch },
      );
      expect(exit).toBe(2);
      expect(hub.requests).toEqual([]);
      await state(`mcp-bearer-stdin-${name}`, {
        argv: ["--app", "mailer", "--bearer-stdin"],
        piped,
      });
    },
  );

  it("mcp-bearer-stdin-needs-answer: --code is still needed", async () => {
    await state("mcp-bearer-stdin-needs-answer", {
      argv: ["--yes", "--bearer-stdin"],
      piped: SENTINEL,
    });
  });
});

describe("koopla pair --mcp: when pair can't ask", () => {
  it("mcp-authorization-needed: no terminal, and no --bearer-stdin", async () => {
    await state("mcp-authorization-needed", {
      argv: ["--hub", LOCAL, "--app", "mailer", "--code", CODE],
      modes: ["piped", "json"],
    });
  });

  it("mcp-authorization-needed-json-tty: --json never prompts", async () => {
    await state("mcp-authorization-needed-json-tty", {
      json: ["--yes", "--code", CODE],
      modes: ["json"],
    });
  });

  it("mcp-authorization-needed-yes: --yes in a terminal doesn't prompt either", async () => {
    await state("mcp-authorization-needed-yes", {
      argv: ["--yes", "--code", CODE],
      modes: PROMPT,
    });
  });

  it("the sentinel token is in no snapshot of any state (§9.7.7)", () => {
    const files = readdirSync(SNAPSHOTS).filter(
      (file) =>
        file.startsWith("pair.mcp-bearer") ||
        file.startsWith("pair.mcp-authorization"),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files)
      expect(
        readFileSync(new URL(file, SNAPSHOTS), "utf8"),
        file,
      ).not.toContain(SENTINEL);
  });
});

describe("the bearer token's checks", () => {
  it.each([
    ["", "empty"],
    ["abc", undefined],
    [SENTINEL, undefined],
    ["a.b-c_d~e+f/g=", undefined],
    ["!", undefined],
    ["~".repeat(BEARER_MAX), undefined],
    ["~".repeat(BEARER_MAX + 1), "too_long"],
    ["Bearer abc", "prefixed"],
    ["bEaReR\tabc", "prefixed"],
    ["Bearerabc", undefined],
    ["a b", "invalid"],
    ["a\tb", "invalid"],
    ["a\nb", "invalid"],
    ["tökén", "invalid"],
    [" abc", "invalid"],
    [`${"a".repeat(BEARER_MAX)} `, "invalid"],
  ])("%j is %s", (value, problem) => {
    expect(bearerProblem(value)).toBe(problem);
  });

  it("is BearerToken's bounds", () => {
    expect(BEARER_MAX).toBe(4096);
  });

  it.each([
    ["abc", "abc"],
    ["abc\n", "abc"],
    ["abc\r\n", "abc"],
    ["abc\n\n", "abc\n"],
    ["\n", ""],
    ["", ""],
    [" abc ", " abc "],
  ])("--bearer-stdin reads %j as %j", (piped, token) => {
    expect(pipedBearer(piped)).toBe(token);
  });
});

describe("readPiped", () => {
  const pipe = (): PassThrough & { isTTY: boolean } =>
    Object.assign(new PassThrough(), { isTTY: false });
  const never = new AbortController().signal;

  it("gives undefined for a terminal, and reads nothing", async () => {
    const stdin = Object.assign(new PassThrough(), { isTTY: true });
    stdin.write("typed");
    expect(await readPiped(stdin, never)).toBeUndefined();
    expect(String(stdin.read() as Buffer)).toBe("typed");
  });

  it("reads every chunk to the end, as UTF-8", async () => {
    const stdin = pipe();
    const reading = readPiped(stdin, never);
    stdin.write("ab");
    stdin.write(Buffer.from([0xc3]));
    stdin.end(Buffer.from([0xa9, 0x0a]));
    expect(await reading).toBe("abé\n");
  });

  it("keeps limit bytes and drains the rest", async () => {
    const stdin = pipe();
    const reading = readPiped(stdin, never, 4);
    stdin.write("abc");
    stdin.write("defgh");
    stdin.end("ijk");
    expect(await reading).toBe("abcd");
    expect(stdin.readableEnded).toBe(true);
  });

  it("is cancelled by the run's signal", async () => {
    const stdin = pipe();
    const controller = new AbortController();
    const reading = readPiped(stdin, controller.signal);
    stdin.write("abc");
    controller.abort("SIGTERM");
    await expect(reading).rejects.toBeInstanceOf(CancelledError);
    await expect(reading).rejects.toMatchObject({ signal: "SIGTERM" });
  });
});
