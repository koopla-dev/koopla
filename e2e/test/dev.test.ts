// koopla dev end to end, on real processes (ADR-0036 §13, the last row): a
// koopla dev --json in a copy of the shop owns the dev hub, a second in a
// copy of the invoicer joins it, both apps start with only their
// .env.local, a saved rule file applies, an event crosses them, a failed
// call is replayed, and quitting both puts each .env.local back exactly and
// removes the session dir and the pointer. Each step is numbered as the
// ADR's row names it.
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { Hub, ReplayStarted, RuleSet } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { invoices, untilReady, type AppName } from "../src/apps.ts";
import { Child } from "../src/child.ts";
import {
  accessOf,
  copyApp,
  devApi,
  DevSession,
  pointerFile,
  readPointer,
  type DevHubAccess,
  type DevRecord,
} from "../src/dev.ts";
import { childEnv } from "../src/env.ts";
import { examples } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

const RULE = "invoice-on-order";
/** The shop's two unpaid test orders (examples/shop/AGENTS.md). */
const FIRST_ORDER = "ord_1001";
const SECOND_ORDER = "ord_1002";

const startMs = 30_000;
const deliveryMs = 15_000;
/** The watcher applies 300 ms after the last change (ADR-0036 §7). */
const applyMs = 10_000;
const stopMs = 30_000;

/**
 * The shop is paired with a real hub before koopla dev runs: its token and
 * hub must come back exactly, the comment and blank line too (ADR-0036 §4).
 */
const realPairing =
  "# Paired with the team's hub\n" +
  "KOOPLA_TOKEN=kpl_live_0123456789abcdef0123456789abcdef\n" +
  "KOOPLA_HUB=https://hub.example.com\n" +
  "\n";

describe("koopla dev", () => {
  let run: Run;
  let broken = false;
  let home: string;
  const dir = {} as Record<AppName, string>;
  const base = {} as Record<AppName, string>;
  /** Each folder's .env.local before koopla dev ran. */
  const before = {} as Record<AppName, string>;
  const dev = {} as Record<AppName, DevSession>;
  const running = {} as Record<AppName, Child>;
  let session: string;
  let hub: DevHubAccess;
  let devUrl: string;
  let failedEvent = "";

  beforeAll(async () => {
    run = await Run.create();
    home = join(run.dir, "koopla-home");
    await mkdir(home);
    for (const app of ["shop", "invoicer"] as const) {
      base[app] = `http://127.0.0.1:${String(await freePort())}`;
      dir[app] = await realpathOf(join(run.dir, app));
    }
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

  /** A folder, made, by the path its processes see (/private/var on macOS). */
  async function realpathOf(path: string): Promise<string> {
    await mkdir(path, { recursive: true });
    return realpath(path);
  }

  function envFile(app: AppName): Promise<string> {
    return readFile(join(dir[app], ".env.local"), "utf8");
  }

  /** Writes the shop's rule file, as an editor saves it. */
  async function saveRule(attempts: number): Promise<void> {
    const yaml = await readFile(
      join(examples, "rules", `${RULE}.yaml`),
      "utf8",
    );
    expect(yaml).toContain("attempts: 5");
    await writeFile(
      join(dir.shop, "rules", `${RULE}.yaml`),
      yaml.replace("attempts: 5", `attempts: ${String(attempts)}`),
    );
  }

  /** Pays an order in the shop and returns the event it published. */
  async function pay(order: string): Promise<string> {
    const res = await fetch(`${base.shop}/orders/${order}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "",
      redirect: "manual",
    });
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("Location") ?? "", base.shop);
    const event = location.searchParams.get("event") ?? "";
    expect(event).toMatch(/^evt_/);
    return event;
  }

  /** Starts an app with pnpm start: KOOPLA_* come only from its .env.local. */
  async function startApp(app: AppName): Promise<Child> {
    const child = run.track(
      Child.start(app, "pnpm", ["start"], {
        cwd: dir[app],
        // Next.js skips .env.local when NODE_ENV is test, as Vitest sets it.
        env: childEnv({
          PORT: new URL(base[app]).port,
          NODE_ENV: "production",
        }),
      }),
    );
    expect(await untilReady(app, base[app], child)).toBe(200);
    return child;
  }

  const isDelivery =
    (event: string, status: string) =>
    (r: DevRecord): boolean =>
      r.type === "delivery" &&
      (r["event"] as { id: string }).id === event &&
      r["status"] === status;

  it("0. copies both apps, the shop paired with a real hub, the invoicer with none", async () => {
    for (const app of ["shop", "invoicer"] as const) {
      await copyApp(app, dir[app]);
    }
    const appUrl = (app: AppName, path: string) =>
      `KOOPLA_APP_URL=${base[app]}${path}\n`;
    before.shop = `${appUrl("shop", "/api/koopla")}${realPairing}`;
    before.invoicer = appUrl("invoicer", "/koopla");
    for (const app of ["shop", "invoicer"] as const) {
      await writeFile(join(dir[app], ".env.local"), before[app]);
    }
    // Its rules folder, still empty: W-DEV-NO-RULES until a file is saved.
    await mkdir(join(dir.shop, "rules"));
  });

  /** Starts koopla dev --json in an app's folder, tracked for the report. */
  function startDev(app: AppName): DevSession {
    const session = DevSession.start(`dev ${app}`, dir[app], home);
    run.track(session.child);
    return session;
  }

  it("1. koopla dev --json in the shop owns the dev hub and pairs the shop", async () => {
    dev.shop = startDev("shop");
    const started = await dev.shop.next(
      "koopla dev starts in the shop",
      startMs,
      (r) => r.type === "started",
    );

    expect(started).toMatchObject({
      joined: false,
      paired: "shop",
      rules: 0,
      warnings: [{ code: "W-DEV-NO-RULES" }],
    });
    devUrl = String(started["hub"]);
    expect(devUrl).toMatch(/^http:\/\/localhost:\d+$/);

    // The pointer names this koopla dev, its session dir and its folder.
    const pointer = await readPointer(home);
    expect(pointer).toEqual({
      pid: dev.shop.child.pid,
      home: expect.stringContaining("koopla-dev-") as string,
      startedIn: dir.shop,
    });
    session = pointer.home;
    hub = await accessOf(session);
    expect(hub.token).toMatch(/^kpl_op_/);
    expect(new URL(hub.url).port).toBe(new URL(devUrl).port);

    // The dev block: the dev token and hub, the app's own line kept, and the
    // comment that says what goes back.
    const text = await envFile("shop");
    const vars = parseEnv(text);
    expect(vars).toMatchObject({
      KOOPLA_APP_URL: `${base.shop}/api/koopla`,
      KOOPLA_HUB: devUrl,
    });
    expect(vars["KOOPLA_TOKEN"]).toMatch(/^kpl_live_/);
    expect(vars["KOOPLA_TOKEN"]).not.toContain("0123456789abcdef");
    expect(text).toContain(
      `# koopla dev (pid ${String(dev.shop.child.pid)}) puts back`,
    );
  });

  it("2. a second koopla dev --json in the invoicer joins it", async () => {
    dev.invoicer = startDev("invoicer");
    const started = await dev.invoicer.next(
      "koopla dev joins in the invoicer",
      startMs,
      (r) => r.type === "started",
    );

    expect(started).toMatchObject({
      hub: devUrl,
      joined: true,
      paired: "invoicer",
    });
    // The owner's pointer stays.
    expect((await readPointer(home)).pid).toBe(dev.shop.child.pid);
    // KOOPLA_HUB only when the hub isn't on the SDK's default, 7400
    // (ADR-0016 §5); the shop's had one, which the block replaced.
    const vars = parseEnv(await envFile("invoicer"));
    expect(vars).toMatchObject({
      KOOPLA_APP_URL: `${base.invoicer}/koopla`,
      KOOPLA_TOKEN: expect.stringMatching(/^kpl_live_/) as string,
    });
    expect(vars["KOOPLA_HUB"]).toBe(
      devUrl === "http://localhost:7400" ? undefined : devUrl,
    );
  });

  it("3. both apps start with their .env.local and connect to the dev hub", async () => {
    running.shop = await startApp("shop");
    running.invoicer = await startApp("invoicer");

    for (const app of ["shop", "invoicer"] as const) {
      const said = new RegExp(
        `^${app} (connected to the hub|isn't connected.*)$`,
      );
      const line = await until(
        `the ${app} connects`,
        startMs,
        () => {
          const match = said.exec(
            running[app]
              .output()
              .split("\n")
              .find((l) => said.test(l)) ?? "",
          );
          return Promise.resolve(
            match === null
              ? { done: false, seen: "nothing yet" }
              : { done: true, value: match[1] },
          );
        },
        [running[app]],
      );
      expect(line).toBe("connected to the hub");
    }
  });

  it("4. saving a rule file applies it", async () => {
    await saveRule(5);
    const applied = await dev.shop.next(
      "the saved rule applies",
      applyMs,
      (r) => r.type === "rules",
      [running.shop, running.invoicer],
    );

    expect(applied).toMatchObject({
      applied: true,
      added: [RULE],
      changed: [],
      removed: [],
      problems: [],
    });
    // Its source is the file's absolute path (ADR-0036 §7).
    const active = await devApi<RuleSet>(hub, "GET", "/api/v1/rules");
    expect(active.rules).toEqual([
      expect.objectContaining({
        rule: RULE,
        source: join(dir.shop, "rules", `${RULE}.yaml`),
      }),
    ]);
  });

  it("5. an event is delivered across them", async () => {
    const event = await pay(FIRST_ORDER);
    const watched = [running.shop, running.invoicer, dev.invoicer.child];
    const delivered = await dev.shop.next(
      "the shop's session sees the delivery",
      deliveryMs,
      isDelivery(event, "delivered"),
      watched,
    );

    expect(delivered).toMatchObject({
      event: { id: event, app: "shop", name: "order.paid" },
      action: { app: "invoicer", name: "create_invoice" },
      rule: RULE,
      outcome: "ok",
      attempt: 1,
      max_attempts: 5,
      replay: null,
      problems: [],
    });
    // The joined session sees the same delivery, and the invoicer billed it.
    await dev.invoicer.next(
      "the invoicer's session sees the delivery",
      deliveryMs,
      isDelivery(event, "delivered"),
      watched,
    );
    expect(await invoices(base.invoicer)).toHaveLength(1);
  });

  it("6. a call that failed is replayed, as r sends it", async () => {
    // One attempt, so a stopped invoicer's call fails at once.
    await saveRule(1);
    await dev.shop.next(
      "the changed rule applies",
      applyMs,
      (r) => r.type === "rules" && (r["changed"] as string[]).includes(RULE),
      [running.shop, running.invoicer],
    );
    await running.invoicer.stop();
    failedEvent = await pay(SECOND_ORDER);
    const failed = await dev.shop.next(
      "the call to the stopped invoicer fails",
      deliveryMs,
      isDelivery(failedEvent, "failed"),
      [running.shop],
    );
    expect(failed).toMatchObject({
      outcome: "unreachable",
      reason: "attempts_exhausted",
      attempt: 1,
      max_attempts: 1,
      replay: null,
    });

    running.invoicer = await startApp("invoicer");
    // r is a key of the full screen, which --json has none of: this is the
    // request it sends for a selected event (ADR-0036 §10), with the
    // operator token from the session dir, as the session reads it.
    const started = await devApi<ReplayStarted>(
      hub,
      "POST",
      "/api/v1/replays",
      { select: { ids: [failedEvent] }, against: "current" },
    );
    expect(started.calls).toHaveLength(1);

    const replayed = await dev.shop.next(
      "the replayed call is delivered",
      deliveryMs,
      isDelivery(failedEvent, "delivered"),
      [running.shop, running.invoicer],
    );
    expect(replayed).toMatchObject({
      outcome: "ok",
      replay: started.replay.id,
      attempt: 1,
    });
    expect(await invoices(base.invoicer)).toHaveLength(1);
  });

  it("7. quitting the joined session puts the invoicer's .env.local back exactly", async () => {
    expect(await dev.invoicer.child.interrupt()).toBe(130);

    expect(dev.invoicer.records().at(-1)).toMatchObject({
      type: "stopped",
      ok: true,
      events: null,
      failed: null,
    });
    expect(await envFile("invoicer")).toBe(before.invoicer);
    // The owner's hub keeps running, and its pointer stays.
    expect((await readPointer(home)).pid).toBe(dev.shop.child.pid);
    expect((await devApi<Hub>(hub, "GET", "/api/v1/hub")).name).toBe(
      "koopla dev",
    );
  });

  it("8. quitting the owner puts the shop's .env.local back exactly and removes the session dir and the pointer", async () => {
    expect(await dev.shop.child.interrupt()).toBe(130);

    const stopped = dev.shop.records().at(-1);
    expect(stopped).toMatchObject({ type: "stopped", ok: true });
    expect(stopped?.["events"]).toBeGreaterThanOrEqual(2);
    expect(await envFile("shop")).toBe(before.shop);
    await expect(stat(session)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(pointerFile(home))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await until("the dev hub stops", stopMs, async () => {
      try {
        await fetch(`${hub.url}/api/v1/hub`);
        return { done: false, seen: "the dev hub still answers" };
      } catch {
        return { done: true, value: undefined };
      }
    });
  });
});
