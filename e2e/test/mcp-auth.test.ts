// BORG-486's "done when", end to end on real processes (ADR-0030 §11): an
// MCP server that needs a bearer token is paired with one, called with it,
// given a new one when it rotates, and sent nothing once its token is
// revoked. Neither token shows anywhere the hub, the CLI or the API writes.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CallAttempt, EventDetail } from "@koopla/spec/types";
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
/** The server's first token, and the one it rotates to. */
const FIRST = "mcp-e2e-sentinel-first-5d8a";
const SECOND = "mcp-e2e-sentinel-second-c27e";

const deliveryMs = 15_000;
/**
 * A released retry goes out when its backoff ends, 30 s after the first
 * attempt by default (ADR-0013 §5), so the held call gets that and a margin.
 */
const releaseMs = 45_000;

function orderPaid(order: string) {
  return {
    order: { id: order },
    customer: { email: "ada@example.com" },
    total: 42.5,
    currency: "EUR",
  };
}

describe("MCP servers that need a bearer token", () => {
  let run: Run;
  let hub: Hub;
  let mailer: HttpMailer;
  let port = 0;
  let code = "";
  let tokenId = "";
  let broken = false;
  const files = { outbox: "", requests: "" };
  /** Every CLI run, for step 7. */
  const cliRuns: CliRun[] = [];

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

  async function startMailer(name: string, bearer: string): Promise<void> {
    mailer = await startHttpMailer(
      name,
      port,
      files.outbox,
      mailerTools,
      run.dir,
      {
        bearer,
        requests: files.requests,
      },
    );
    run.track(mailer.child);
  }

  async function pair(input?: string): Promise<CliRun> {
    const args = [
      "pair",
      "--mcp",
      mailer.url,
      "--app",
      APP,
      "--hub",
      hub.url,
      "--code",
      code,
    ];
    const result = await koopla(
      input === undefined ? [...args, "--yes"] : [...args, "--bearer-stdin"],
      { cwd: run.dir, ...(input !== undefined && { input }) },
    );
    cliRuns.push(result);
    return run.cli(result);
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

  it("1. starts the hub and the mailer, which wants a bearer token", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);
    await startMailer("mailer", FIRST);
    const answer = await fetch(mailer.url, { method: "POST" });
    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  it("2. (koopla pair --mcp --yes) without a token is E-MCP-AUTHORIZATION, and the code isn't spent", async () => {
    code = await hub.createPairingCode();
    const result = await pair();

    expect(result.exitCode).toBe(1);
    expect(result.result).toMatchObject({
      ok: false,
      error: {
        code: "E-MCP-AUTHORIZATION",
        reason: "authorization",
        url: mailer.url,
      },
    });
  });

  it("3. (koopla pair --mcp --bearer-stdin) with the same code publishes mailer@1.0.0 with a bearer token", async () => {
    const result = await pair(`${FIRST}\n`);

    expect(result.exitCode).toBe(0);
    expect(result.result).toMatchObject({
      ok: true,
      app: APP,
      version: "1.0.0",
      mcp: { url: mailer.url, outcome: "published", credential: "bearer" },
    });
    const { tokens } = await hub.tokens();
    const token = tokens.find((t) => t.app === APP);
    expect(token?.serverCredential).toMatchObject({
      kind: "bearer",
      origin: new URL(mailer.url).origin,
      state: "ok",
    });
    tokenId = token?.id ?? "";
  });

  it("4. a rule calls send_receipt with the token: the first done when", async () => {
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
      orderPaid("ord_3001"),
    );
    await attempt(id, (c) => c.outcome === "ok", "deliver with the token");

    expect(await outbox(files.outbox)).toMatchObject([
      { tool: "send_receipt", arguments: { order: "ord_3001" } },
    ]);
  });

  it("5. the server rotates its token: calls are held on 401 until the operator sets the new one", async () => {
    await mailer.child.stop();
    await startMailer("mailer-rotated", SECOND);

    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_3002"),
    );
    await attempt(
      id,
      (c) => c.outcome === "unreachable" && c.httpStatus === 401,
      "hold the call on 401",
    );
    expect(await outbox(files.outbox)).toHaveLength(1);

    const sync = await hub.setServerCredential(tokenId, SECOND);
    expect(sync).toMatchObject({ app: APP, version: "1.0.0" });
    await attempt(
      id,
      (c) => c.outcome === "ok",
      "deliver the held call",
      releaseMs,
    );
    expect(await outbox(files.outbox)).toMatchObject([
      { arguments: { order: "ord_3001" } },
      { arguments: { order: "ord_3002" } },
    ]);
  });

  it("6. a revoked token sends the server nothing: the second done when", async () => {
    await hub.revokeToken(tokenId);
    const before = (await mailerRequests(files.requests)).length;

    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_3003"),
    );
    await attempt(
      id,
      (c) => c.outcome === "refused" && c.reason === "not_serving",
      "refuse the call",
    );

    expect(await mailerRequests(files.requests)).toHaveLength(before);
    expect(await outbox(files.outbox)).toHaveLength(2);
    const { entries } = await hub.audit("?kind=token");
    expect(entries.filter((e) => e.action === "token.revoked")).toMatchObject([
      { detail: { serverCredential: "bearer" } },
    ]);
  });

  it("7. neither token appears in the hub's log, the CLI's output, the tokens, the events or the audit export", async () => {
    const places: Record<string, string> = {
      "the hub's output": hub.child.output(),
      "the CLI's output": cliRuns
        .map((r) => `${JSON.stringify(r.result)}\n${r.stderr}`)
        .join("\n"),
      "GET /api/v1/tokens": await hub.text("/api/v1/tokens"),
      "GET /api/v1/events": await hub.text("/api/v1/events?limit=100"),
      "GET /api/v1/audit/export": await hub.text("/api/v1/audit/export"),
    };
    for (const [place, text] of Object.entries(places)) {
      expect(text, place).not.toContain(FIRST);
      expect(text, place).not.toContain(SECOND);
    }
  });
});
