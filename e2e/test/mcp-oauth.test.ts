// BORG-507's "done when", end to end on real processes (ADR-0034 §15): an
// MCP server that accepts only OAuth is paired after a sign-in in a browser,
// called with the hub's access token, refreshed with nobody present, shown as
// needing a sign-in when its authorization server forgets the grant, signed
// in to again from the API, and revoked, which deletes the grant and asks
// the authorization server to revoke it. No token, code or state shows in
// anything the hub, the CLI or the API writes.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CallAttempt, EventDetail, Token } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { koopla, type CliRun } from "../src/cli.ts";
import { Hub } from "../src/hub.ts";
import {
  mailerRequests,
  mailerTools,
  outbox,
  startHttpMailer,
  type HttpMailer,
} from "../src/mailer.ts";
import { examples } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

const APP = "mailer";
const RULE = "receipt-on-order";
/**
 * The access token's lifetime. Under 10 minutes, the hub refreshes at half
 * its life (ADR-0034 §8), so about every 10 seconds.
 */
const TTL = 20;

const deliveryMs = 15_000;
/** Two refresh periods and a margin. */
const refreshMs = 45_000;
/**
 * A call held on 401 goes out when its backoff ends, 30 s after the first
 * attempt by default (ADR-0013 §5), so the released call gets that and a
 * margin.
 */
const releaseMs = 45_000;

/**
 * A value the mailer or the hub draws for OAuth: 32 random bytes in
 * base64url, as access and refresh tokens, codes, states and verifiers are.
 * Nothing else the hub writes has that shape.
 */
const oauthValue = /(?<![\w-])[\w-]{43}(?![\w-])/gu;

function orderPaid(order: string) {
  return {
    order: { id: order },
    customer: { email: "ada@example.com" },
    total: 42.5,
    currency: "EUR",
  };
}

describe("MCP servers that need an OAuth sign-in", () => {
  let run: Run;
  let hub: Hub;
  let mailer: HttpMailer;
  let port = 0;
  let code = "";
  let tokenId = "";
  let broken = false;
  const files = { outbox: "", requests: "" };
  /** Every CLI run, for step 8. */
  const cliRuns: CliRun[] = [];
  /** Every authorization code and state the browser carried, for step 8. */
  const carried: string[] = [];

  beforeAll(async () => {
    run = await Run.create();
    port = await freePort();
    files.outbox = join(run.dir, "outbox.jsonl");
    files.requests = join(run.dir, "requests.jsonl");
  });

  afterAll(async () => {
    await run.close();
  });

  beforeEach(({ skip, onTestFailed }) => {
    if (broken) skip();
    run.beginStep();
    onTestFailed(() => {
      broken = true;
      console.error(run.report());
    });
  });

  async function startMailer(name: string): Promise<void> {
    mailer = await startHttpMailer(
      name,
      port,
      files.outbox,
      mailerTools,
      run.dir,
      { oauthTtl: TTL, requests: files.requests },
    );
    run.track(mailer.child);
  }

  /**
   * Does what a browser does with a sign-in address: the mailer consents at
   * once and redirects to the hub's callback, which redirects to the
   * dashboard's result page. Returns that page's address.
   */
  async function signIn(authorizationUrl: string): Promise<URL> {
    const authorize = new URL(authorizationUrl);
    carried.push(authorize.searchParams.get("state") ?? "");
    const toHub = await fetch(authorize, { redirect: "manual" });
    expect(toHub.status).toBe(302);
    const callback = new URL(toHub.headers.get("location") ?? "");
    expect(`${callback.origin}${callback.pathname}`).toBe(
      `${hub.url}/api/v1/oauth/callback`,
    );
    carried.push(callback.searchParams.get("code") ?? "");
    const toResult = await fetch(callback, { redirect: "manual" });
    expect(toResult.status).toBe(303);
    expect(toResult.headers.get("cache-control")).toBe("no-store");
    expect(toResult.headers.get("referrer-policy")).toBe("no-referrer");
    return new URL(toResult.headers.get("location") ?? "", hub.url);
  }

  async function mailerToken(): Promise<Token> {
    const { tokens } = await hub.tokens();
    const token = tokens.find((t) => t.app === APP);
    if (token === undefined) throw new Error("mailer has no token");
    return token;
  }

  /** Waits until the event's delivery has a call that matches want. */
  async function attempt(
    event: string,
    want: (call: CallAttempt) => boolean,
    what: string,
    timeoutMs = deliveryMs,
  ): Promise<EventDetail> {
    return until(
      what,
      timeoutMs,
      async () => {
        const detail = await hub.event(event);
        const delivery = detail.deliveries.find((d) => d.rule === RULE);
        const calls = delivery?.calls ?? [];
        return calls.some(want)
          ? { done: true, value: detail }
          : {
              done: false,
              seen: `${JSON.stringify({ ...delivery, calls: undefined })}, calls ${calls.map((c) => c.outcome).join(", ")}`,
            };
      },
      [hub.child, mailer.child],
    );
  }

  /** Waits until the mailer has logged a request that matches want. */
  async function logged(
    want: (r: { path: string; status: number; oauth?: string }) => boolean,
    after: number,
    what: string,
    timeoutMs: number,
  ): Promise<void> {
    await until(
      what,
      timeoutMs,
      async () => {
        const requests = (await mailerRequests(files.requests)).slice(after);
        return requests.some(want)
          ? { done: true, value: undefined }
          : {
              done: false,
              seen: requests
                .map((r) => `${r.path} ${String(r.status)} ${r.oauth ?? ""}`)
                .join(", "),
            };
      },
      [hub.child, mailer.child],
    );
  }

  it("1. starts the hub and the mailer, which accepts only OAuth", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);
    await startMailer("mailer");
    const answer = await fetch(mailer.url, { method: "POST" });
    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toMatch(
      /^Bearer .*resource_metadata=/u,
    );
  });

  it("2. (koopla pair --mcp --oauth) pairs mailer after the sign-in", async () => {
    code = await hub.createPairingCode();
    const results: Promise<URL>[] = [];
    const result = await koopla(
      [
        "pair",
        "--mcp",
        mailer.url,
        "--app",
        APP,
        "--hub",
        hub.url,
        "--code",
        code,
        "--oauth",
        "--yes",
      ],
      {
        cwd: run.dir,
        onStderrLine: (line) => {
          if (line.startsWith("http")) results.push(signIn(line.trim()));
        },
      },
    );
    cliRuns.push(run.cli(result));

    expect(results).toHaveLength(1);
    const page = await results[0];
    expect(page?.pathname).toBe("/oauth/result");
    expect(page?.searchParams.get("outcome")).toBe("connected");
    expect(page?.searchParams.get("app")).toBe(APP);
    expect(result.exitCode).toBe(0);
    expect(result.result).toMatchObject({
      ok: true,
      app: APP,
      version: "1.0.0",
      mcp: { url: mailer.url, outcome: "published", credential: "oauth" },
    });
    const token = await mailerToken();
    expect(token.serverCredential).toMatchObject({
      kind: "oauth",
      origin: new URL(mailer.url).origin,
      issuer: expect.stringContaining(new URL(mailer.url).host) as string,
      state: "ok",
      refreshFailure: null,
    });
    tokenId = token.id;
  });

  it("3. a rule calls send_receipt with the hub's access token: the first done when", async () => {
    const shop = JSON.parse(
      await readFile(join(examples, "shop/koopla.json"), "utf8"),
    ) as unknown;
    await hub.publishManifest(shop);
    const rules = join(run.dir, "rules");
    await mkdir(rules);
    await writeFile(
      join(rules, `${RULE}.yaml`),
      [
        `rule: ${RULE}`,
        "on: shop.order.paid",
        `call: ${APP}.send_receipt`,
        "map:",
        "  to: $.customer.email",
        "  order: $.order.id",
        "  amount: $.total",
        "  currency: $.currency",
        "",
      ].join("\n"),
    );
    const apply = await koopla(
      ["rules", "apply", rules, "--hub", hub.url, "--yes"],
      {
        cwd: run.dir,
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      },
    );
    cliRuns.push(run.cli(apply));
    expect(apply.result).toMatchObject({ ok: true, applied: true });

    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_4001"),
    );
    await attempt(id, (c) => c.outcome === "ok", "deliver with OAuth");
    expect(await outbox(files.outbox)).toMatchObject([
      { tool: "send_receipt", arguments: { order: "ord_4001" } },
    ]);
  });

  it("4. the hub refreshes the access token with nobody present, and calls with the new one", async () => {
    await logged(
      (r) =>
        r.path === "/token" && r.oauth === "refresh_token" && r.status === 200,
      0,
      "refresh the access token",
      refreshMs,
    );
    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_4002"),
    );
    await attempt(id, (c) => c.outcome === "ok", "deliver after a refresh");
    expect(await outbox(files.outbox)).toHaveLength(2);
  });

  it("5. the mailer forgets the grant: a refused refresh shows on the token and in the audit log", async () => {
    await mailer.child.stop();
    const before = (await mailerRequests(files.requests)).length;
    await startMailer("mailer-restarted");
    await logged(
      (r) => r.path === "/token" && r.oauth === "refresh_token",
      before,
      "try to refresh at the restarted mailer",
      refreshMs,
    );

    const token = await until(
      "show needs_consent",
      deliveryMs,
      async () => {
        const t = await mailerToken();
        return t.serverCredential?.state === "needs_consent"
          ? { done: true, value: t }
          : { done: false, seen: JSON.stringify(t.serverCredential) };
      },
      [hub.child],
    );
    expect(token.serverCredential).toMatchObject({
      kind: "oauth",
      state: "needs_consent",
      refreshFailure: { failure: "refused", error: "invalid_grant" },
    });
    const { entries } = await hub.audit("?kind=token");
    expect(
      entries.filter((e) => e.action === "token.consent_lapsed"),
    ).toMatchObject([
      { actor: "hub", detail: { token: tokenId, failure: "refused" } },
    ]);
  });

  it("6. a sign-in from the API makes the grant good again", async () => {
    const consent = await hub.startConsent(tokenId);
    expect(consent).toMatchObject({
      app: APP,
      token: tokenId,
      state: "pending",
    });
    const page = await signIn(consent.authorizationUrl);
    expect(page.searchParams.get("outcome")).toBe("connected");
    expect(await hub.consent(consent.id)).toMatchObject({ state: "done" });
    expect((await mailerToken()).serverCredential).toMatchObject({
      kind: "oauth",
      state: "ok",
      refreshFailure: null,
    });

    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_4003"),
    );
    await attempt(
      id,
      (c) => c.outcome === "ok",
      "deliver after signing in again",
      releaseMs,
    );
  });

  it("7. a revoked token deletes the grant and asks the mailer to revoke it: the third done when", async () => {
    const before = (await mailerRequests(files.requests)).length;
    await hub.revokeToken(tokenId);
    await logged(
      (r) => r.path === "/revoke" && r.oauth === "revoke refresh_token",
      before,
      "revoke the refresh token at the mailer",
      deliveryMs,
    );
    const revoked = (await mailerRequests(files.requests)).length;

    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_4004"),
    );
    await attempt(
      id,
      (c) => c.outcome === "refused" && c.reason === "not_serving",
      "refuse the call",
    );
    const after = (await mailerRequests(files.requests)).slice(revoked);
    expect(after.filter((r) => r.path === "/mcp")).toEqual([]);
    const { entries } = await hub.audit("?kind=token");
    expect(entries.filter((e) => e.action === "token.revoked")).toMatchObject([
      { detail: { serverCredential: "oauth" } },
    ]);
  });

  it("8. no token, code or state appears in the hub's log, the CLI's output, the tokens, the events or the audit export", async () => {
    const places: Record<string, string> = {
      "the hub's output": hub.child.output(),
      // The sign-in address carries the state on purpose: it is the one line
      // pair prints it on (ADR-0034 §12).
      "the CLI's output": cliRuns
        .map(
          (r) =>
            `${JSON.stringify(r.result)}\n${r.stderr
              .split("\n")
              .filter((line) => !line.startsWith("http"))
              .join("\n")}`,
        )
        .join("\n"),
      "GET /api/v1/tokens": await hub.text("/api/v1/tokens"),
      "GET /api/v1/events": await hub.text("/api/v1/events?limit=100"),
      "GET /api/v1/audit/export": await hub.text("/api/v1/audit/export"),
    };
    expect(carried.filter((v) => v === "")).toEqual([]);
    for (const [place, text] of Object.entries(places)) {
      for (const value of carried) expect(text, place).not.toContain(value);
      expect(text.match(oauthValue) ?? [], place).toEqual([]);
    }
  });
});
