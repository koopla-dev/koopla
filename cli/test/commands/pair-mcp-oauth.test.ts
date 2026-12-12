// koopla pair --mcp with a server that needs an OAuth sign-in, in every
// state of spec cli-pair §9.8 (ADR-0034 §12). The opener is faked, and the
// clock moves only when pair sleeps between polls. Every state runs with a
// sentinel state, code and access token in the fake hub's answers: none may
// appear anywhere but the sign-in address's own line (§9.8.6).
import { readdirSync, readFileSync } from "node:fs";
import type { Consent, PairingPending, Problem } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { pair } from "../../src/commands/pair/index.js";
import { POLL_EVERY } from "../../src/commands/pair/sign-in.js";
import { sameOrigin, siteOf } from "../../src/hub/index.js";
import { cleanApps, tempDir } from "../support/apps.js";
import { CTRL_C, type FakeHost } from "../support/host.js";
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
const PUBLIC = "https://hub.acme.internal";
const CODE = "KPL-7Q4-M2X";
const SERVER = "https://mailer.acme.internal/mcp";
const ISSUER = "https://auth.acme.internal";
const CONSENT_ID = "cs_4f1c09a2e7b3d815";

/** The sentinels (§9.8.6): what the CLI must never print. */
const STATE = "st-sentinel-5e1b";
const AUTH_CODE = "code-sentinel-93d0";
const ACCESS_TOKEN = "access-sentinel-2a7c";
const BEARER = "mcp-sentinel-7f3c9a";
const SECRETS = [STATE, AUTH_CODE, ACCESS_TOKEN, BEARER];

/** The sign-in address: the one line the state may appear on. */
const AUTH_URL = `${ISSUER}/authorize?client_id=c_19f2&state=${STATE}`;
const CALLBACK = "/api/v1/oauth/callback";
/** A consent lasts 10 minutes, on the fake clock that starts at 0. */
const EXPIRES = new Date(10 * 60_000).toISOString();

const npx = { npm_command: "exec" };
const SNAPSHOTS = new URL("../__snapshots__/commands/", import.meta.url);
const UNAUTHORIZED = "The server answered 401 Unauthorized";
/** Enter for the hub, Enter for the suggested app id, then the code. */
const ANSWERS = ["\r", "\r", `${CODE}\r`];
const FLAG = ["--hub", LOCAL, "--app", "mailer", "--code", CODE, "--oauth"];

function consent(redirect = `${LOCAL}${CALLBACK}`): Consent {
  return {
    id: CONSENT_ID,
    app: "mailer",
    token: null,
    issuer: ISSUER,
    authorizationUrl: AUTH_URL,
    redirectUri: redirect,
    expiresAt: EXPIRES,
    state: "pending",
    reason: null,
    error: null,
  };
}

const pending = (redirect?: string): Answer => ({
  status: 202,
  body: { consent: consent(redirect) } satisfies PairingPending,
});

/** mcp_unreachable as ADR-0034 §6's hub answers it, naming the issuer. */
const NEEDS_SIGN_IN: Answer = {
  status: 502,
  body: problem(502, "mcp_unreachable", UNAUTHORIZED, {
    reason: "authorization",
    authorizationServer: ISSUER,
  }),
};

/** A detail the CLI never repeats, holding the code and access token. */
const LEAKY = `The hub saw code=${AUTH_CODE} and access_token=${ACCESS_TOKEN}`;

const consentFailed = (reason: string, error?: string): Answer => ({
  status: 409,
  body: problem(409, "consent_failed", LEAKY, {
    reason: reason as NonNullable<Problem["reason"]>,
    ...(error === undefined ? {} : { error }),
  }),
});

/** oauth_unavailable; issuer null when the hub didn't get that far. */
const unavailable = (
  reason: string,
  detail = LEAKY,
  issuer: string | null = ISSUER,
): Answer => ({
  status: 502,
  body: problem(502, "oauth_unavailable", detail, {
    reason: reason as NonNullable<Problem["reason"]>,
    ...(issuer === null ? {} : { authorizationServer: issuer }),
  }),
});

interface Script {
  /** The answer to oauth: {}. */
  readonly start?: Route;
  /** The answers to oauth: { consent }, in turn; then the pairing. */
  readonly polls?: readonly Answer[];
}

/**
 * A hub whose server needs a sign-in: a pairing without a credential is
 * refused, oauth {} starts the sign-in, and each poll answers in turn
 * until the hub pairs. A bearer token pairs at once.
 */
function signInHub(script: Script = {}): Route {
  const polls = [...(script.polls ?? [pending(), pending()])];
  return (request: Request) => {
    const { mcp } = request.body as {
      mcp: { bearer?: string; oauth?: { consent?: string } };
    };
    if (mcp.bearer !== undefined) return pairedMcp()(request);
    if (mcp.oauth === undefined) return NEEDS_SIGN_IN;
    if (mcp.oauth.consent === undefined) {
      const answer = script.start ?? pending();
      return typeof answer === "function" ? answer(request) : answer;
    }
    expect(mcp.oauth.consent).toBe(CONSENT_ID);
    return polls.shift() ?? pairedMcp({ issuer: ISSUER })(request);
  };
}

function routes(pairing: Route, hub = LOCAL): Record<string, Route> {
  return {
    [`${hub}/api/v1/hub`]: HUB,
    [`${hub}/api/v1/pairings`]: pairing,
  };
}

interface State {
  /** Arguments after pair --mcp <server>. */
  readonly argv?: readonly string[];
  /** Arguments with --json; argv by default. */
  readonly json?: readonly string[];
  readonly answers?: readonly string[];
  readonly piped?: string;
  readonly script?: Script;
  readonly hub?: string;
  /** The whole argv, for a state that isn't pair --mcp. */
  readonly command?: readonly string[];
  readonly modes?: readonly ModeName[];
  readonly opens?: boolean;
  /** The clock moves with each sleep, from 0. */
  readonly clock?: boolean;
  /** Aborts the run as Ctrl-C does, at the first sleep. */
  readonly ctrlC?: boolean;
}

/** The fake host's clock and sleep, fresh for each run. */
function clocked(s: State): Pick<Invocation, "now" | "sleep" | "during"> {
  let time = 0;
  let host: FakeHost | undefined;
  return {
    now: () => time,
    sleep: (ms) => {
      if (s.ctrlC === true) host?.abort("SIGINT");
      if (s.clock === true) time += ms;
      return Promise.resolve();
    },
    during: (running) => {
      time = 0;
      host = running;
    },
  };
}

function invocation(s: State): Invocation {
  const hub = s.hub ?? LOCAL;
  return {
    commands: [pair],
    env: npx,
    cwd: tempDir,
    fetch: () => scriptedHub(routes(signInHub(s.script), hub)).fetch,
    exec: () => {
      throw new Error("pair --mcp runs no program: the opener is the host's");
    },
    secret: SECRETS,
    carrier: AUTH_URL,
    jsonStderr: true,
    ...clocked(s),
    ...(s.opens === undefined ? {} : { opens: s.opens }),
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

/** The bodies of the pairing requests a run sent. */
async function sent(
  argv: readonly string[],
  mode: ModeName,
  s: State,
  more: Partial<Invocation> = {},
): Promise<{ bodies: unknown[]; host: FakeHost; exit: number }> {
  const hub = scriptedHub(routes(signInHub(s.script), s.hub ?? LOCAL));
  const { exit, host } = await capture(
    ["pair", "--mcp", SERVER, ...argv],
    mode,
    { ...invocation(s), fetch: () => hub.fetch, ...more },
  );
  return {
    bodies: hub.requests
      .filter((r) => r.url.endsWith("/pairings"))
      .map((r) => r.body),
    host,
    exit,
  };
}

const TERMINAL: readonly ModeName[] = ["pretty", "no-color"];
const start = { code: CODE, mcp: { app: "mailer", url: SERVER, oauth: {} } };
const poll = {
  code: CODE,
  mcp: { app: "mailer", url: SERVER, oauth: { consent: CONSENT_ID } },
};

afterAll(cleanApps);

describe("koopla pair --mcp: the choice, the browser and the wait", () => {
  it("mcp-oauth-choice: yes opens the browser, then polls every 2 s until 201", async () => {
    const slept: number[] = [];
    const hub = scriptedHub(routes(signInHub()));
    const { exit, host } = await capture(["pair", "--mcp", SERVER], "pretty", {
      ...invocation({}),
      answers: [...ANSWERS, "\r"],
      fetch: () => hub.fetch,
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    });
    expect(exit).toBe(0);
    expect(host.opened).toEqual([AUTH_URL]);
    expect(
      hub.requests
        .filter((r) => r.url.endsWith("/pairings"))
        .map((r) => r.body),
    ).toEqual([
      { code: CODE, mcp: { app: "mailer", url: SERVER } },
      start,
      poll,
      poll,
      poll,
    ]);
    expect(slept).toEqual([POLL_EVERY, POLL_EVERY, POLL_EVERY]);
    expect(POLL_EVERY).toBe(2000);
    await state("mcp-oauth-choice", {
      answers: [...ANSWERS, "\r"],
      modes: TERMINAL,
    });
  });

  it("mcp-oauth-choose-bearer: no goes straight to the bearer prompt", async () => {
    const { bodies, host } = await sent([], "pretty", {
      answers: [...ANSWERS, "n\r", `${BEARER}\r`],
    });
    expect(host.opened).toEqual([]);
    expect(bodies).toEqual([
      { code: CODE, mcp: { app: "mailer", url: SERVER } },
      { code: CODE, mcp: { app: "mailer", url: SERVER, bearer: BEARER } },
    ]);
    await state("mcp-oauth-choose-bearer", {
      answers: [...ANSWERS, "n\r", `${BEARER}\r`],
      modes: TERMINAL,
    });
  });

  it("mcp-oauth-choice-yes-flag: --yes in a terminal takes the browser", async () => {
    await state("mcp-oauth-choice-yes-flag", {
      argv: ["--yes", "--code", CODE],
      modes: TERMINAL,
    });
  });

  it("mcp-oauth-opener-failed: the address to open, without saying it opened", async () => {
    await state("mcp-oauth-opener-failed", {
      answers: [...ANSWERS, "\r"],
      opens: false,
      modes: TERMINAL,
    });
  });

  it("mcp-oauth-ctrl-c: one quiet line, exit 130, and no more polls", async () => {
    const { exit, bodies } = await sent([], "pretty", {
      answers: [...ANSWERS, "\r"],
      ctrlC: true,
    });
    expect(exit).toBe(130);
    expect(bodies).toEqual([
      { code: CODE, mcp: { app: "mailer", url: SERVER } },
      start,
    ]);
    await state("mcp-oauth-ctrl-c", {
      answers: [...ANSWERS, "\r"],
      ctrlC: true,
      modes: TERMINAL,
    });
  });

  it("asks nothing at Ctrl-C in the bearer prompt after a no", async () => {
    const { exit, host } = await sent([], "pretty", {
      answers: [...ANSWERS, "n\r", CTRL_C],
    });
    expect(exit).toBe(130);
    expect(host.text("stderr")).not.toContain("Stopped waiting");
  });
});

describe("koopla pair --mcp --oauth", () => {
  it("mcp-oauth-flag: oauth {} with the first request, the address on stderr alone in --json", async () => {
    const { bodies, host, exit } = await sent(FLAG, "json", {});
    expect(exit).toBe(0);
    expect(bodies).toEqual([start, poll, poll, poll]);
    expect(host.opened).toEqual([]);
    expect(host.text("stderr")).toBe(`${AUTH_URL}\n`);
    await state("mcp-oauth-flag", {
      argv: ["--app", "mailer", "--code", CODE, "--oauth"],
      json: ["--yes", "--code", CODE, "--oauth"],
      answers: ["\r"],
    });
  });

  it("mcp-oauth-flag-piped: no opener, no spinner: the waiting aside", async () => {
    const { host } = await sent(FLAG, "piped", {});
    expect(host.opened).toEqual([]);
    await state("mcp-oauth-flag-piped", {
      argv: FLAG,
      modes: ["piped", "forced"],
    });
  });

  it("mcp-oauth-not-needed: pairs as §9.1, with no address and no credential", async () => {
    const script = { start: pairedMcp() } satisfies Script;
    const { host } = await sent(FLAG, "pretty", { script });
    expect(host.opened).toEqual([]);
    await state("mcp-oauth-not-needed", { argv: FLAG, script });
  });

  it("mcp-oauth-without-mcp: an app's own pairing needs no sign-in", async () => {
    await state("mcp-oauth-without-mcp", { command: ["pair", "--oauth"] });
  });

  it("mcp-oauth-with-bearer-stdin: local, exit 2, nothing read or sent", async () => {
    const { bodies, exit } = await sent(
      ["--app", "mailer", "--code", CODE, "--oauth", "--bearer-stdin"],
      "json",
      { piped: BEARER },
    );
    expect(exit).toBe(2);
    expect(bodies).toEqual([]);
    await state("mcp-oauth-with-bearer-stdin", {
      argv: ["--app", "mailer", "--code", CODE, "--oauth", "--bearer-stdin"],
      piped: BEARER,
    });
  });

  it("prints a long address whole, on a line of its own", async () => {
    const long = `${ISSUER}/authorize?response_type=code&client_id=c_19f2a7e3&redirect_uri=${encodeURIComponent(`${LOCAL}${CALLBACK}`)}&scope=mcp&state=${STATE}&code_challenge=Q4nGQ8zT1bVw&code_challenge_method=S256`;
    const script: Script = {
      start: {
        status: 202,
        body: { consent: { ...consent(), authorizationUrl: long } },
      },
    };
    for (const mode of ["pretty", "no-color", "piped"] as const) {
      const { host } = await sent(FLAG, mode, { script }, { carrier: long });
      expect(host.opened).toEqual(mode === "piped" ? [] : [long]);
      expect(
        host.writes.some((w) => w.stream === "stderr" && w.text.includes(long)),
        mode,
      ).toBe(true);
      if (mode !== "pretty")
        expect(host.text("stderr").split("\n"), mode).toContain(`  ${long}`);
    }
  });
});

describe("W-CALLBACK-ADDRESS", () => {
  const callback = (redirect: string): State => ({
    hub: PUBLIC,
    script: { start: pending(redirect) },
    argv: ["--hub", PUBLIC, "--app", "mailer", "--code", CODE],
    answers: ["\r"],
    json: ["--hub", PUBLIC, "--app", "mailer", "--code", CODE, "--oauth"],
  });

  it("mcp-oauth-callback-loopback: the redirect on 127.0.0.1, the hub reached elsewhere", async () => {
    await state(
      "mcp-oauth-callback-loopback",
      callback(`http://127.0.0.1:7400${CALLBACK}`),
    );
  });

  it("mcp-oauth-callback-other: the redirect at another HTTPS address", async () => {
    await state(
      "mcp-oauth-callback-other",
      callback(`https://koopla.acme.dev${CALLBACK}`),
    );
  });

  it("mcp-oauth-callback-same: localhost and 127.0.0.1 on one port warn nothing", async () => {
    const s: State = {
      script: { start: pending(`http://127.0.0.1:7400${CALLBACK}`) },
      argv: FLAG,
    };
    const { host } = await sent(FLAG, "json", s);
    expect(host.text("stdout")).toContain('"warnings": []');
    await state("mcp-oauth-callback-same", s);
  });

  it.each([
    ["http://127.0.0.1:7400/x", "http://localhost:7400", true],
    ["http://[::1]:7400/x", "http://127.0.0.1:7400", true],
    ["http://localhost/x", "http://127.0.0.1:80", true],
    ["https://hub.acme.internal/x", "https://hub.acme.internal", true],
    ["https://HUB.acme.internal:443/x", "https://hub.acme.internal", true],
    ["http://127.0.0.1:7401/x", "http://localhost:7400", false],
    ["https://127.0.0.1:7400/x", "http://localhost:7400", false],
    ["http://127.0.0.2:7400/x", "http://localhost:7400", false],
    ["http://127.0.0.1:7400/x", "https://hub.acme.internal", false],
    ["not a url", "http://localhost:7400", false],
  ])("%s is at %s: %s", (redirect, hub, same) => {
    expect(sameOrigin(redirect, hub)).toBe(same);
  });

  it.each([
    ["https://auth.acme.internal", "auth.acme.internal"],
    ["https://auth.acme.internal:8443/x", "auth.acme.internal:8443"],
    ["http://127.0.0.1:4101/mcp", "http://127.0.0.1:4101"],
    ["not a url", "not a url"],
  ])("writes %s as %s", (address, site) => {
    expect(siteOf(address)).toBe(site);
  });
});

describe("E-MCP-SIGN-IN", () => {
  it.each([
    ["denied", consentFailed("denied")],
    ["refused", consentFailed("refused", "invalid_scope")],
    ["refused-no-error", consentFailed("refused")],
    ["token-request-failed", consentFailed("token_request_failed")],
    ["tools-unlisted", consentFailed("tools_unlisted")],
    ["expired", consentFailed("expired")],
  ])("mcp-sign-in-%s: at a poll, exit 1", async (name, failure) => {
    await state(`mcp-sign-in-${name}`, {
      argv: FLAG,
      script: { polls: [pending(), failure] },
    });
  });

  it("mcp-sign-in-deadline: pair stops when expiresAt passes, still pending", async () => {
    const script: Script = {
      polls: Array.from({ length: 400 }, () => pending()),
    };
    const { bodies, exit } = await sent(FLAG, "json", { script, clock: true });
    expect(exit).toBe(1);
    // 10 minutes of polls every 2 seconds, after the start.
    expect(bodies).toHaveLength(1 + (10 * 60_000) / POLL_EVERY);
    await state("mcp-sign-in-deadline", { argv: FLAG, script, clock: true });
  });
});

describe("E-MCP-AUTHORIZATION and OAuth", () => {
  it("mcp-authorization-needed-oauth: can't ask, so the tries name --oauth first", async () => {
    await state("mcp-authorization-needed-oauth", {
      argv: ["--hub", LOCAL, "--app", "mailer", "--code", CODE],
      modes: ["piped", "json"],
    });
  });

  it.each([
    ["no-metadata", "no_metadata", LEAKY],
    [
      "metadata-invalid",
      "metadata_invalid",
      "The protected resource metadata names https://other.acme.internal/mcp, not this server.",
    ],
    ["no-pkce", "no_pkce", LEAKY],
    ["no-registration", "no_registration", LEAKY],
    ["registration-refused", "registration_refused", LEAKY],
    ["unreachable", "unreachable", LEAKY],
  ])(
    "mcp-oauth-unavailable-%s: the why from the reason",
    async (name, reason, detail) => {
      await state(`mcp-oauth-unavailable-${name}`, {
        argv: FLAG,
        script: { start: unavailable(reason, detail) },
      });
    },
  );

  it("mcp-oauth-unavailable-no-issuer: the authorization server unknown", async () => {
    await state("mcp-oauth-unavailable-no-issuer", {
      argv: FLAG,
      script: { start: unavailable("no_pkce", LEAKY, null) },
    });
  });

  it("mcp-oauth-unavailable-choice: after a yes, the try says to answer no", async () => {
    await state("mcp-oauth-unavailable-choice", {
      answers: [...ANSWERS, "\r"],
      script: { start: unavailable("unreachable") },
      modes: TERMINAL,
    });
  });
});

describe("secrets in no output (§9.8.6)", () => {
  it("the state is only ever on the address's own line, and the code and access token nowhere", () => {
    const files = readdirSync(SNAPSHOTS).filter(
      (file) =>
        file.startsWith("pair.mcp-oauth") ||
        file.startsWith("pair.mcp-sign-in") ||
        file.startsWith("pair.mcp-authorization-needed-oauth"),
    );
    expect(files.length).toBeGreaterThan(50);
    for (const file of files) {
      const text = readFileSync(new URL(file, SNAPSHOTS), "utf8");
      for (const secret of [AUTH_CODE, ACCESS_TOKEN, BEARER])
        expect(text, file).not.toContain(secret);
      for (const line of text.split("\n").filter((l) => l.includes(STATE)))
        expect(line.replaceAll(/\{\/?[a-z]?\}/gu, "").trim(), file).toBe(
          AUTH_URL,
        );
    }
  });
});
