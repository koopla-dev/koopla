// hub/: addresses, discovery and the client (ADR-0016 §9). Scripted answers
// are checked against hub-api.schema.json by test/support/hub.ts.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HUB,
  HubClient,
  HubError,
  ManifestRefusedError,
  NotAHubError,
  PairingCodeExpiredError,
  PairingCodeInvalidError,
  PairingCodeUsedError,
  ScopeMissingError,
  TooManyAttemptsError,
  VersionConflictError,
  candidateOf,
  parseHubAddress,
  probe,
  shortAddress,
  unreachableOf,
} from "../../src/hub/index.js";
import { portOf } from "../../src/hub/address.js";
import {
  CancelledError,
  HubUnreachableError,
  type CliError,
} from "../../src/kit/index.js";
import type { Fetch } from "../../src/router/index.js";
import {
  HUB,
  failure,
  paired,
  problem,
  scriptedHub,
  type Route,
} from "../support/hub.js";

describe("parseHubAddress", () => {
  it.each([
    ["http://localhost:7400", "http://localhost:7400"],
    ["localhost:7400", "http://localhost:7400"],
    ["127.0.0.1:7400/", "http://127.0.0.1:7400"],
    ["127.4.5.6", "http://127.4.5.6"],
    ["[::1]:7400", "http://[::1]:7400"],
    ["hub.acme.internal", "https://hub.acme.internal"],
    ["HUB.Acme.Internal:443", "https://hub.acme.internal"],
    ["hub.lan:7400", "https://hub.lan:7400"],
    ["http://hub.lan:7400", "http://hub.lan:7400"],
    ["https://acme.dev/koopla/", "https://acme.dev/koopla"],
    ["acme.dev/koopla//", "https://acme.dev/koopla"],
    ["  https://hub.acme.internal  ", "https://hub.acme.internal"],
  ])("%s → %s", (input, url) => {
    expect(parseHubAddress(input)).toEqual({ ok: true, url });
  });

  it.each([
    ["ftp://hub.acme.internal", "scheme"],
    ["ws://localhost:7400", "scheme"],
    ["https://user:secret@hub.acme.internal", "credentials"],
    ["hub.acme.internal?x=1", "query"],
    ["https://hub.acme.internal/?", "query"],
    ["hub.acme.internal#top", "fragment"],
    ["", "malformed"],
    ["http://", "malformed"],
  ])("refuses %s: %s", (input, problem) => {
    expect(parseHubAddress(input)).toEqual({ ok: false, problem });
  });

  it.each([
    ["http://localhost:7400", "localhost:7400"],
    ["https://acme.dev/koopla", "acme.dev/koopla"],
    ["http://hub.lan:7400", "http://hub.lan:7400"],
    ["https://localhost:7400", "https://localhost:7400"],
  ])("shows %s as %s in a hint", (address, short) => {
    expect(shortAddress(address)).toBe(short);
  });

  it.each([
    ["http://localhost:7500", "7500"],
    ["http://localhost", "80"],
    ["https://hub.acme.internal", "443"],
  ])("%s connects to port %s", (address, port) => {
    expect(portOf(address)).toBe(port);
  });
});

describe("candidateOf: one address, the first that is set", () => {
  const env = "https://env.example";
  const file = "https://file.example";
  it.each([
    [
      { flag: "flag.example", env, envFile: file },
      "https://flag.example",
      "flag",
    ],
    [{ flag: undefined, env, envFile: file }, env, "env"],
    [{ flag: undefined, env: " ", envFile: file }, file, "env_file"],
    [
      { flag: undefined, env: undefined, envFile: undefined },
      DEFAULT_HUB,
      "default",
    ],
  ] as const)("%o", (sources, hub, source) => {
    expect(candidateOf(sources)).toEqual({
      ok: true,
      candidate: { hub, source },
    });
  });

  it("names KOOPLA_HUB when its value isn't an address", () => {
    expect(
      candidateOf({ flag: undefined, env: "ftp://x", envFile: undefined }),
    ).toEqual({
      ok: false,
      name: "KOOPLA_HUB",
      value: "ftp://x",
      problem: "scheme",
    });
  });
});

const options = (fetch: Fetch, signal = new AbortController().signal) => ({
  fetch,
  signal,
  command: "pair",
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("the probe", () => {
  const at = (route: Route) =>
    scriptedHub({ [`${DEFAULT_HUB}/api/v1/hub`]: route });

  it("finds a hub by its 401 unauthenticated, without following redirects", async () => {
    const hub = at(HUB);
    const client = await probe(
      { hub: DEFAULT_HUB, source: "default" },
      options(hub.fetch),
    );
    expect(client.hub).toBe(DEFAULT_HUB);
    expect(hub.requests).toEqual([
      {
        url: `${DEFAULT_HUB}/api/v1/hub`,
        method: "GET",
        body: undefined,
        redirect: "manual",
      },
    ]);
  });

  it.each([
    [
      { status: 200, body: "<html>" },
      { hub: DEFAULT_HUB, status: 200 },
    ],
    [
      { status: 401, body: "nope" },
      { hub: DEFAULT_HUB, status: 401 },
    ],
    [
      { status: 404, body: problem(404, "not_found", "No.") },
      { hub: DEFAULT_HUB, status: 404 },
    ],
    [
      { status: 307, headers: { location: "https://login.example/" } },
      { hub: DEFAULT_HUB, redirect: "https://login.example/" },
    ],
  ] as const)("anything else isn't a hub: %o", async (route, details) => {
    const error = await rejection(
      probe({ hub: DEFAULT_HUB, source: "default" }, options(at(route).fetch)),
    );
    expect(error).toBeInstanceOf(NotAHubError);
    expect((error as CliError).details).toEqual(details);
  });

  it.each([
    [
      DEFAULT_HUB,
      [
        { label: "check what runs on port 7400" },
        {
          label: "or use another hub",
          command: "pair --hub https://hub.acme.internal",
        },
      ],
    ],
    [
      "http://localhost:3000",
      [
        {
          label: "use the hub's address",
          command: "pair --hub http://localhost:7400",
        },
      ],
    ],
  ] as const)("not a hub at %s: what to try", (hub, tries) => {
    const error = new NotAHubError(
      hub,
      { kind: "status", status: 200 },
      "pair",
    );
    expect(
      error.tries.map((tried) =>
        tried.command === undefined
          ? { label: tried.label }
          : { label: tried.label, command: tried.command.text },
      ),
    ).toEqual(tries);
  });

  it.each([
    ["http://localhost:7500", "docker run -p 127.0.0.1:7500:7400 koopla/hub"],
    ["http://localhost", "docker run -p 127.0.0.1:80:7400 koopla/hub"],
  ])(
    "nothing at %s given by --hub: start one on its port",
    async (hub, command) => {
      const error = await rejection(
        probe({ hub, source: "flag" }, options(scriptedHub({}).fetch)),
      );
      expect(error).toBeInstanceOf(HubUnreachableError);
      expect((error as CliError).tries[0]?.command?.text).toBe(command);
    },
  );

  it.each(["refused", "dns", "tls", "timeout"] as const)(
    "no answer, %s, is E-HUB-UNREACHABLE with its source",
    async (reason) => {
      const error = await rejection(
        probe(
          { hub: "https://hub.acme.internal", source: "env" },
          options(
            scriptedHub({
              "https://hub.acme.internal/api/v1/hub": { fail: reason },
            }).fetch,
          ),
        ),
      );
      expect(error).toBeInstanceOf(HubUnreachableError);
      expect((error as CliError).details).toEqual({
        hub: "https://hub.acme.internal",
        reason,
        source: "env",
      });
      expect((error as CliError).why).toContain("KOOPLA_HUB points here.");
    },
  );

  it("times out the whole request, with a small timeout", async () => {
    const client = new HubClient(
      DEFAULT_HUB,
      options(at({ hang: true }).fetch),
    );
    const error = await rejection(client.probe({ timeout: 20 }));
    expect(error).toBeInstanceOf(HubUnreachableError);
    expect((error as CliError).details).toMatchObject({ reason: "timeout" });
  });

  it("Ctrl-C aborts the request: CancelledError, never exit 3", async () => {
    const controller = new AbortController();
    const client = new HubClient(
      DEFAULT_HUB,
      options(at({ hang: true }).fetch, controller.signal),
    );
    const pending = rejection(client.probe({ timeout: 5000 }));
    controller.abort("SIGINT");
    expect(await pending).toEqual(new CancelledError("SIGINT"));
  });
});

describe("unreachableOf", () => {
  it.each([
    [failure("refused"), "refused"],
    [failure("dns"), "dns"],
    [failure("tls"), "tls"],
    [failure("timeout"), "timeout"],
    [new TypeError("fetch failed", { cause: { code: "EAI_AGAIN" } }), "dns"],
    [
      new TypeError("fetch failed", {
        cause: { code: "DEPTH_ZERO_SELF_SIGNED_CERT" },
      }),
      "tls",
    ],
    [
      new TypeError("fetch failed", {
        cause: { code: "UND_ERR_CONNECT_TIMEOUT" },
      }),
      "timeout",
    ],
    [
      new TypeError("fetch failed", {
        cause: { errors: [{ code: "ECONNREFUSED" }, { code: "ECONNREFUSED" }] },
      }),
      "refused",
    ],
    [new Error("odd"), "refused"],
  ] as const)("%s → %s", (error, reason) => {
    expect(unreachableOf(error)).toBe(reason);
  });
});

describe("the exchange", () => {
  const MANIFEST = {
    koopla: "0.1",
    app: "shop",
    version: "2.4.1",
    transport: { kind: "http", url: "https://shop.example/koopla" },
    actions: {},
    events: {},
  };
  const exchange = {
    request: { code: "KPL-7Q4-M2X", manifest: MANIFEST },
    code: "KPL-7Q4-M2X",
    app: "shop",
    version: "2.4.1",
  };
  const answering = (route: Route) =>
    new HubClient(
      DEFAULT_HUB,
      options(scriptedHub({ [`${DEFAULT_HUB}/api/v1/pairings`]: route }).fetch),
    ).pair(exchange, { timeout: 1000 });

  it("returns the 201", async () => {
    const pairing = await answering(paired({ using: 1 }));
    expect(pairing.rules).toEqual({ using: 1, paused: [] });
    expect(pairing.hub.name).toBe("hub.local");
  });

  it("refuses a 201 that breaks the schema", async () => {
    // Not through scriptedHub, which refuses to script a bad body.
    const fetch: Fetch = () =>
      Promise.resolve(Response.json({ secret: "x" }, { status: 201 }));
    const error = await rejection(
      new HubClient(DEFAULT_HUB, options(fetch)).pair(exchange, {
        timeout: 1000,
      }),
    );
    expect(error).toBeInstanceOf(HubError);
    expect((error as CliError).details).toMatchObject({
      problem: { code: "response_invalid" },
    });
  });

  it.each([
    [problem(400, "pairing_code_invalid", "x"), PairingCodeInvalidError],
    [problem(410, "pairing_code_expired", "x"), PairingCodeExpiredError],
    [problem(410, "pairing_code_used", "x"), PairingCodeUsedError],
    [
      problem(429, "too_many_attempts", "Try again in 42 seconds."),
      TooManyAttemptsError,
    ],
    [
      problem(403, "forbidden", "x", { scope: "events:publish" }),
      ScopeMissingError,
    ],
    [problem(403, "forbidden", "x"), HubError],
    [
      problem(409, "version_conflict", "x", { app: "shop", version: "2.4.1" }),
      VersionConflictError,
    ],
    [problem(500, "internal", "x"), HubError],
    [problem(415, "unsupported_media_type", "x"), HubError],
  ] as const)("maps %o", async (body, type) => {
    expect(
      await rejection(answering({ status: body.status, body })),
    ).toBeInstanceOf(type);
  });

  it("reads Retry-After for too_many_attempts", async () => {
    const body = problem(429, "too_many_attempts", "Try again soon.");
    const error = await rejection(
      answering({ status: 429, body, headers: { "retry-after": "17" } }),
    );
    expect((error as CliError).details).toEqual({ retry_after: 17 });
  });

  it("hands manifest_invalid's problems back unchanged", async () => {
    const problems = [
      { code: "schema", at: "/version", message: "must match" },
    ];
    const error = await rejection(
      answering({
        status: 422,
        body: problem(422, "manifest_invalid", "x", { problems }),
      }),
    );
    expect(error).toBeInstanceOf(ManifestRefusedError);
    expect((error as ManifestRefusedError).problems).toEqual(problems);
  });

  it("a 5xx without a problem is E-HUB-ERROR", async () => {
    const error = await rejection(
      answering({ status: 502, body: "Bad gateway" }),
    );
    expect((error as CliError).details).toEqual({
      problem: {
        code: "http_502",
        detail: "It answered 502 without a problem.",
      },
    });
  });
});
