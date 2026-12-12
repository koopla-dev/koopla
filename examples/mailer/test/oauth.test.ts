import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveHttp, type HttpMailer, type HttpOptions } from "../src/http.js";
import { Outbox } from "../src/outbox.js";
import { RequestLog, type RequestEntry } from "../src/requests.js";
import { createMailer } from "../src/tools.js";

// What the hub registers with (ADR-0034 §4): a public client with PKCE and a
// loopback redirect URI.
const REDIRECT = "http://127.0.0.1:7400/api/v1/oauth/callback";
const HUB_CLIENT = {
  client_name: "Koopla hub",
  client_uri: "https://koopla.dev",
  redirect_uris: [REDIRECT],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

let dir: string;
let outbox: Outbox;
let mailer: HttpMailer;
// Every secret the tests see, to search the request log for.
const secrets: string[] = [];

/** Serves the mailer with MAILER_OAUTH on port, logging to requests.jsonl. */
function serve(
  oauth: NonNullable<HttpOptions["oauth"]>,
  port = 0,
): Promise<HttpMailer> {
  return serveHttp(
    () => createMailer({ outbox, tools: ["send_email"] }),
    port,
    () => undefined,
    { oauth, requests: new RequestLog(join(dir, "requests.jsonl")) },
  );
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mailer-oauth-"));
  outbox = new Outbox(join(dir, "outbox.jsonl"));
  mailer = await serve({ ttl: 3600 });
});

afterAll(async () => {
  await mailer.close();
  await rm(dir, { recursive: true, force: true });
});

/**
 * fetch on a fresh connection each time. A restarted mailer listens on the
 * port its first run used, and a socket Node's fetch kept from that run can
 * be handed to the next request before the client sees the server closed
 * it, which fails as ECONNRESET or "other side closed".
 */
function request(
  input: URL | string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Connection", "close");
  return fetch(input, { ...init, headers });
}

function base(server: HttpMailer): string {
  return new URL("/", server.url).href;
}

function remember<T extends string | undefined>(value: T): T {
  if (value !== undefined) secrets.push(value);
  return value;
}

async function register(
  server: HttpMailer,
  body: Record<string, unknown> = HUB_CLIENT,
): Promise<Response> {
  return request(new URL("/register", server.url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function clientId(server: HttpMailer): Promise<string> {
  const response = await register(server);
  const { client_id } = (await response.json()) as { client_id: string };
  return client_id;
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = remember(randomBytes(32).toString("base64url"));
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

interface Authorize {
  client: string;
  challenge: string;
  resource?: string | null;
  scope?: string;
  state?: string;
}

/** Opens the authorize endpoint as a browser would, without following. */
function authorize(server: HttpMailer, params: Authorize): Promise<Response> {
  const url = new URL("/authorize", server.url);
  const query: Record<string, string> = {
    response_type: "code",
    client_id: params.client,
    redirect_uri: REDIRECT,
    code_challenge: params.challenge,
    code_challenge_method: "S256",
    scope: params.scope ?? "mail offline_access",
    state: remember(params.state ?? randomBytes(16).toString("base64url")),
  };
  const resource = params.resource === undefined ? server.url : params.resource;
  if (resource !== null) query["resource"] = resource;
  url.search = new URLSearchParams(query).toString();
  return request(url, { redirect: "manual" });
}

/** Posts a form to the token or revocation endpoint. */
function post(
  server: HttpMailer,
  path: "/token" | "/revoke",
  form: Record<string, string>,
): Promise<Response> {
  return request(new URL(path, server.url), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
}

async function tokensOf(response: Response): Promise<Tokens> {
  expect(response.status).toBe(200);
  const tokens = (await response.json()) as Tokens;
  remember(tokens.access_token);
  remember(tokens.refresh_token);
  return tokens;
}

/** A code from a consent, with its verifier. */
async function code(
  server: HttpMailer,
  client: string,
): Promise<{ code: string; verifier: string }> {
  const { verifier, challenge } = pkce();
  const response = await authorize(server, { client, challenge });
  const location = new URL(response.headers.get("location") ?? "");
  return { code: remember(location.searchParams.get("code") ?? ""), verifier };
}

/** A grant: register, consent and trade the code. */
async function grant(
  server: HttpMailer,
): Promise<{ client: string; tokens: Tokens }> {
  const client = await clientId(server);
  const { code: c, verifier } = await code(server, client);
  const tokens = await tokensOf(
    await post(server, "/token", {
      grant_type: "authorization_code",
      client_id: client,
      code: c,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      resource: server.url,
    }),
  );
  return { client, tokens };
}

function refresh(
  server: HttpMailer,
  client: string,
  token: string,
  resource = server.url,
): Promise<Response> {
  return post(server, "/token", {
    grant_type: "refresh_token",
    client_id: client,
    refresh_token: token,
    resource,
  });
}

function listTools(server: HttpMailer, token?: string): Promise<Response> {
  return request(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

async function errorOf(response: Response): Promise<string> {
  const { error } = (await response.json()) as { error: string };
  return error;
}

async function requestLog(): Promise<{
  text: string;
  entries: RequestEntry[];
}> {
  // Each line is written once the answer is sent, so give it a moment.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const text = await readFile(join(dir, "requests.jsonl"), "utf8");
  const entries = text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as RequestEntry);
  return { text, entries };
}

describe("the mailer with MAILER_OAUTH", () => {
  it("publishes protected resource metadata for /mcp", async () => {
    const response = await request(
      new URL("/.well-known/oauth-protected-resource/mcp", mailer.url),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      resource: mailer.url,
      authorization_servers: [base(mailer)],
    });
  });

  it("publishes authorization server metadata the hub can use", async () => {
    const response = await request(
      new URL("/.well-known/oauth-authorization-server", mailer.url),
    );
    const metadata = (await response.json()) as Record<string, unknown>;

    expect(metadata).toMatchObject({
      issuer: base(mailer),
      authorization_endpoint: `${base(mailer)}authorize`,
      token_endpoint: `${base(mailer)}token`,
      registration_endpoint: `${base(mailer)}register`,
      revocation_endpoint: `${base(mailer)}revoke`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
    expect(metadata["scopes_supported"]).toContain("offline_access");
    expect(metadata["token_endpoint_auth_methods_supported"]).toEqual(["none"]);
  });

  it("answers /mcp 401 with a Bearer challenge naming its metadata", async () => {
    const metadata = `${base(mailer)}.well-known/oauth-protected-resource/mcp`;

    for (const response of [
      await listTools(mailer),
      await listTools(mailer, "not-a-token"),
      await request(mailer.url),
    ]) {
      expect(response.status).toBe(401);
      const challenge = response.headers.get("www-authenticate") ?? "";
      expect(challenge).toMatch(/^Bearer /);
      expect(challenge).toContain(`resource_metadata="${metadata}"`);
    }
  });

  it("registers a public client with a loopback redirect URI", async () => {
    const response = await register(mailer);
    const client = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(201);
    expect(client).toMatchObject({
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    });
    expect(client["client_id"]).toEqual(expect.any(String));
    expect(client).not.toHaveProperty("client_secret");
  });

  it("registers every client as a public one, with no secret", async () => {
    const response = await register(mailer, {
      ...HUB_CLIENT,
      token_endpoint_auth_method: "client_secret_post",
    });
    const client = (await response.json()) as Record<string, unknown>;

    expect(client["token_endpoint_auth_method"]).toBe("none");
    expect(client).not.toHaveProperty("client_secret");
  });

  it("refuses a redirect URI that is neither https nor loopback http", async () => {
    const response = await register(mailer, {
      ...HUB_CLIENT,
      redirect_uris: ["http://hub.example.com/api/v1/oauth/callback"],
    });

    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe("invalid_client_metadata");
  });

  it("consents at once: 302 to the redirect URI with code, state and iss", async () => {
    const client = await clientId(mailer);
    const { challenge } = pkce();
    const response = await authorize(mailer, {
      client,
      challenge,
      state: "state-7",
    });
    const location = new URL(response.headers.get("location") ?? "");

    expect(response.status).toBe(302);
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
    expect(location.searchParams.get("code")).toEqual(expect.any(String));
    expect(location.searchParams.get("state")).toBe("state-7");
    expect(location.searchParams.get("iss")).toBe(base(mailer));
  });

  it.each([
    ["another resource", { resource: "http://127.0.0.1:1/mcp" }],
    ["no resource", { resource: null }],
  ])("redirects with invalid_target for %s", async (_name, params) => {
    const client = await clientId(mailer);
    const { challenge } = pkce();
    const response = await authorize(mailer, {
      client,
      challenge,
      ...params,
    });
    const location = new URL(response.headers.get("location") ?? "");

    expect(response.status).toBe(302);
    expect(location.searchParams.get("error")).toBe("invalid_target");
    expect(location.searchParams.has("code")).toBe(false);
  });

  it("redirects with invalid_scope for a scope it doesn't know", async () => {
    const client = await clientId(mailer);
    const { challenge } = pkce();
    const response = await authorize(mailer, {
      client,
      challenge,
      scope: "mail admin",
    });
    const location = new URL(response.headers.get("location") ?? "");

    expect(location.searchParams.get("error")).toBe("invalid_scope");
  });

  it("issues Bearer access and refresh tokens that /mcp takes", async () => {
    const { tokens } = await grant(mailer);

    expect(tokens).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "mail offline_access",
    });
    expect(tokens.refresh_token).toEqual(expect.any(String));
    expect((await listTools(mailer, tokens.access_token)).status).toBe(200);
  });

  it("checks PKCE: a wrong verifier gets invalid_grant", async () => {
    const client = await clientId(mailer);
    const { code: c } = await code(mailer, client);
    const response = await post(mailer, "/token", {
      grant_type: "authorization_code",
      client_id: client,
      code: c,
      code_verifier: pkce().verifier,
      redirect_uri: REDIRECT,
      resource: mailer.url,
    });

    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe("invalid_grant");
  });

  it("checks resource at the token endpoint", async () => {
    const client = await clientId(mailer);
    const { code: c, verifier } = await code(mailer, client);
    const response = await post(mailer, "/token", {
      grant_type: "authorization_code",
      client_id: client,
      code: c,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      resource: "http://127.0.0.1:1/mcp",
    });

    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe("invalid_target");
  });

  it("takes a code once", async () => {
    const client = await clientId(mailer);
    const { code: c, verifier } = await code(mailer, client);
    const form = {
      grant_type: "authorization_code",
      client_id: client,
      code: c,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      resource: mailer.url,
    };
    await tokensOf(await post(mailer, "/token", form));
    const again = await post(mailer, "/token", form);

    expect(again.status).toBe(400);
    expect(await errorOf(again)).toBe("invalid_grant");
  });

  it("rotates the refresh token: the old one is invalid after use", async () => {
    const { client, tokens } = await grant(mailer);
    const next = await tokensOf(
      await refresh(mailer, client, tokens.refresh_token),
    );
    const reused = await refresh(mailer, client, tokens.refresh_token);

    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(next.expires_in).toBe(3600);
    expect(reused.status).toBe(400);
    expect(await errorOf(reused)).toBe("invalid_grant");
    expect((await listTools(mailer, next.access_token)).status).toBe(200);
    await tokensOf(await refresh(mailer, client, next.refresh_token));
  });

  it("checks resource on a refresh", async () => {
    const { client, tokens } = await grant(mailer);
    const response = await refresh(
      mailer,
      client,
      tokens.refresh_token,
      "http://127.0.0.1:1/mcp",
    );

    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe("invalid_target");
  });

  it("revokes a refresh token and its grant's access tokens (RFC 7009)", async () => {
    const { client, tokens } = await grant(mailer);
    const revoked = await post(mailer, "/revoke", {
      client_id: client,
      token: tokens.refresh_token,
    });

    expect(revoked.status).toBe(200);
    expect((await refresh(mailer, client, tokens.refresh_token)).status).toBe(
      400,
    );
    expect((await listTools(mailer, tokens.access_token)).status).toBe(401);
  });

  it("revokes an access token alone", async () => {
    const { client, tokens } = await grant(mailer);
    await post(mailer, "/revoke", {
      client_id: client,
      token: tokens.access_token,
    });

    expect((await listTools(mailer, tokens.access_token)).status).toBe(401);
    await tokensOf(await refresh(mailer, client, tokens.refresh_token));
  });

  it("answers 200 to a revocation of a token it doesn't know", async () => {
    const client = await clientId(mailer);
    const response = await post(mailer, "/revoke", {
      client_id: client,
      token: "never-issued",
    });

    expect(response.status).toBe(200);
  });

  it("logs the kind of each token and revocation request, never a value", async () => {
    const { client, tokens } = await grant(mailer);
    const { entries: before } = await requestLog();
    const next = await tokensOf(
      await refresh(mailer, client, tokens.refresh_token),
    );
    await listTools(mailer, next.access_token);
    await post(mailer, "/revoke", {
      client_id: client,
      token: next.refresh_token,
    });
    await post(mailer, "/revoke", {
      client_id: client,
      token: next.access_token,
    });
    const { text, entries } = await requestLog();

    expect(entries.slice(before.length)).toMatchObject([
      { method: "POST", path: "/token", status: 200, oauth: "refresh_token" },
      { method: "POST", path: "/mcp", status: 200, bearer: "ok" },
      { path: "/revoke", status: 200, oauth: "revoke refresh_token" },
      { path: "/revoke", status: 200, oauth: "revoke unknown" },
    ]);
    expect(entries).toContainEqual(
      expect.objectContaining({
        path: "/token",
        status: 200,
        oauth: "authorization_code",
      }),
    );
    expect(entries).toContainEqual(
      expect.objectContaining({ path: "/mcp", status: 401, bearer: "wrong" }),
    );
    expect(entries.find((entry) => entry.path === "/mcp")).not.toHaveProperty(
      "oauth",
    );
    for (const secret of secrets) expect(text).not.toContain(secret);
  });
});

describe("MAILER_OAUTH_TTL", () => {
  it("sets how long an access token lasts, in seconds", async () => {
    let later = 0;
    const short = await serve({ ttl: 20, now: () => Date.now() + later });
    try {
      const { client, tokens } = await grant(short);

      expect(tokens.expires_in).toBe(20);
      later = 19_000;
      expect((await listTools(short, tokens.access_token)).status).toBe(200);
      later = 21_000;
      expect((await listTools(short, tokens.access_token)).status).toBe(401);
      // The refresh token outlives it.
      const next = await tokensOf(
        await refresh(short, client, tokens.refresh_token),
      );
      expect((await listTools(short, next.access_token)).status).toBe(200);
    } finally {
      await short.close();
    }
  });
});

describe("a restarted mailer", () => {
  it("forgets every grant: a refresh gets invalid_grant, a new consent works", async () => {
    const first = await serve({ ttl: 3600 });
    const port = Number(new URL(first.url).port);
    const { client, tokens } = await grant(first);
    await first.close();

    const second = await serve({ ttl: 3600 }, port);
    try {
      const response = await refresh(second, client, tokens.refresh_token);

      expect(response.status).toBe(400);
      expect(await errorOf(response)).toBe("invalid_grant");
      expect((await listTools(second, tokens.access_token)).status).toBe(401);
      // The registration is its client_id, so it outlives the restart.
      const { code: c, verifier } = await code(second, client);
      await tokensOf(
        await post(second, "/token", {
          grant_type: "authorization_code",
          client_id: client,
          code: c,
          code_verifier: verifier,
          redirect_uri: REDIRECT,
          resource: second.url,
        }),
      );
    } finally {
      await second.close();
    }
  });
});
