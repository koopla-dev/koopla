// BORG-524's "done when", end to end on real processes (ADR-0035 §13): two
// local hubs, Ada's and Bo's, each link echo to a team hub through a proxy
// the test controls. Events go up, calls come down, a third link can't act
// for their apps, a dropped link holds calls and events and loses none, and
// an unlink leaves both hubs working until a new link sends what was held.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  DeliveryDetail,
  EventPage,
  EventReceipt,
  LinkCreated,
  PairingCode,
  Problem,
} from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { OutboxEntry } from "../fixtures/link/control.ts";
import { Child } from "../src/child.ts";
import { koopla } from "../src/cli.ts";
import { childEnv } from "../src/env.ts";
import { Hub } from "../src/hub.ts";
import { root } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Proxy } from "../src/proxy.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

const fixtures = join(root, "e2e/fixtures/link");

const startMs = 30_000;
const deliveryMs = 15_000;
/** Past ADR-0031's backoff after a few failed tries (1 s doubling). */
const reconnectMs = 45_000;
/** How long a held call is watched to see that nothing sends it. */
const heldMs = 1_500;

/** What GET /api/v1/upstream and daemon link --json say of the link. */
interface LinkState {
  readonly state: "unlinked" | "linked" | "reconnecting";
  readonly hub: string | null;
  readonly link: string | null;
  readonly apps: readonly {
    readonly app: string;
    readonly as: string;
    readonly online: boolean;
    readonly session: boolean;
  }[];
  readonly outbox: { readonly waiting: number; readonly failed: number };
  readonly reason: string | null;
}

interface Message {
  readonly message: string;
}

/** One of the two local hubs, with its echo app. */
interface Local {
  readonly name: "ada" | "bo";
  readonly home: string;
  readonly env: Readonly<Record<string, string>>;
  hub: Hub;
  proxy: Proxy;
  readonly echoDir: string;
  echo: Child;
  controlPort: number;
}

describe("a team hub link", () => {
  let run: Run;
  let team: Hub;
  let teamEnv: Record<string, string>;
  let sink: Child;
  let sinkPort = 0;
  let sinkDir = "";
  let broken = false;
  const locals: Partial<Record<"ada" | "bo", Local>> = {};
  /** Each link state steps 2 to 8 saw, in order, for step 10. */
  const states: Record<"ada" | "bo", string[]> = { ada: [], bo: [] };

  beforeAll(async () => {
    run = await Run.create();
  });

  afterAll(async () => {
    for (const local of Object.values(locals)) await local.proxy.close();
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

  function local(name: "ada" | "bo"): Local {
    const found = locals[name];
    if (found === undefined) throw new Error(`${name}'s hub didn't start`);
    return found;
  }

  function watched(): Child[] {
    return [
      team.child,
      sink,
      ...Object.values(locals).flatMap((l) => [l.hub.child, l.echo]),
    ];
  }

  /**
   * l's link as its hub reports it, the state `daemon status` shows. The CLI
   * asks only the daemon on localhost:7400, and these hubs run on free
   * ports, so the test reads GET /api/v1/upstream itself.
   */
  async function status(l: Local): Promise<LinkState> {
    const answer = await l.hub.request("GET", "/api/v1/upstream");
    if (answer.status !== 200) {
      throw new Error(
        `GET /api/v1/upstream answered ${String(answer.status)}: ${await answer.text()}`,
      );
    }
    return (await answer.json()) as LinkState;
  }

  /** Waits until l's link is in state, with every shared app's session open when linked. */
  async function reaches(
    l: Local,
    state: LinkState["state"],
    step: string,
  ): Promise<LinkState> {
    const link = await until(
      step,
      state === "linked" ? reconnectMs : deliveryMs,
      async () => {
        const now = await status(l);
        const ready =
          now.state === state &&
          (state !== "linked" || now.apps.every((a) => a.session));
        return ready
          ? { done: true, value: now }
          : { done: false, seen: JSON.stringify(now) };
      },
      watched(),
    );
    states[l.name].push(state);
    return link;
  }

  async function post<T>(
    port: number,
    path: string,
    body: unknown = {},
  ): Promise<T> {
    const res = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok)
      throw new Error(
        `POST ${path}: ${String(res.status)} ${await res.text()}`,
      );
    return (await res.json()) as T;
  }

  const ping = (l: Local, message: string) =>
    post<EventReceipt>(l.controlPort, "/ping", { message });
  const tick = (message: string) =>
    post<EventReceipt>(sinkPort, "/tick", { message });

  async function outbox(dir: string): Promise<OutboxEntry[]> {
    const text = await readFile(join(dir, "outbox.jsonl"), "utf8").catch(
      () => "",
    );
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as OutboxEntry);
  }

  /** The entries of dir's outbox for rule with message, once there are want. */
  function arrived(
    dir: string,
    rule: string,
    message: string,
    step: string,
    want = 1,
  ): Promise<OutboxEntry[]> {
    return until(
      step,
      deliveryMs,
      async () => {
        const entries = (await outbox(dir)).filter(
          (e) => e.rule === rule && (e.input as Message).message === message,
        );
        return entries.length >= want
          ? { done: true, value: entries }
          : { done: false, seen: JSON.stringify(await outbox(dir)) };
      },
      watched(),
    );
  }

  /** hub's events from app named event, newest first. */
  async function eventsOf(
    hub: Hub,
    app: string,
    event: string,
  ): Promise<EventPage["events"]> {
    const page = await hub.events(`?app=${encodeURIComponent(app)}&limit=100`);
    return page.events.filter((e) => e.app === app && e.event === event);
  }

  async function delivery(id: string, rule: string): Promise<DeliveryDetail> {
    const found = (await team.event(id)).deliveries.find(
      (d) => d.rule === rule,
    );
    if (found === undefined)
      throw new Error(`event ${id} has no delivery for ${rule}`);
    return found;
  }

  /** Waits until the tick's call to ada-echo is held, then checks nothing sends it. */
  async function held(id: string, step: string): Promise<void> {
    const pending = (d: DeliveryDetail) =>
      d.state === "pending" && d.attempts === 0 && d.calls.length === 0;
    await until(
      step,
      deliveryMs,
      async () => {
        const d = await delivery(id, "ticks-to-ada");
        return pending(d)
          ? { done: true, value: d }
          : { done: false, seen: JSON.stringify(d) };
      },
      watched(),
    );
    await sleep(heldMs);
    expect(pending(await delivery(id, "ticks-to-ada"))).toBe(true);
  }

  async function failingCalls(app: string): Promise<number> {
    return (
      (await team.traffic()).apps.find((a) => a.app === app)?.failingCalls ?? 0
    );
  }

  async function linkCode(name: string): Promise<string> {
    const made = run.cli(
      await koopla(["links", "code", name, "--hub", team.url], {
        cwd: run.dir,
        env: teamEnv,
      }),
    );
    expect(made.result).toMatchObject({ ok: true, link: name });
    return String(made.result["code"]);
  }

  async function link(l: Local, code: string): Promise<void> {
    const linked = run.cli(
      await koopla(
        ["daemon", "link", l.proxy.url, "--code", code, "--app", "echo"],
        {
          cwd: run.dir,
          env: l.env,
        },
      ),
    );
    expect(linked.result).toMatchObject({
      ok: true,
      link: { link: l.name, hub: l.proxy.url },
    });
  }

  it("1. pairs echo on each local hub and sink on the team hub", async () => {
    const teamDir = join(run.dir, "team");
    await mkdir(teamDir);
    team = await Hub.start(teamDir);
    run.track(team.child);
    teamEnv = { KOOPLA_OPERATOR_TOKEN: team.operatorToken };

    for (const name of ["ada", "bo"] as const) {
      const dir = join(run.dir, name);
      const home = join(dir, "home");
      const echoDir = join(dir, "echo");
      await mkdir(echoDir, { recursive: true });
      const hub = await Hub.startHome(`${name}-hub`, home);
      run.track(hub.child);
      const proxy = await Proxy.start(team.url);
      const env = { KOOPLA_HOME: home };
      await copyFile(
        join(fixtures, "echo", "koopla.json"),
        join(echoDir, "koopla.json"),
      );
      const pair = run.cli(
        await koopla(["pair", "--hub", hub.url, "--yes"], {
          cwd: echoDir,
          env,
        }),
      );
      expect(pair.result).toMatchObject({ ok: true, app: "echo" });
      const controlPort = await freePort();
      const echo = run.track(
        Child.start(
          `${name}-echo`,
          process.execPath,
          [join(fixtures, "echo", "app.ts")],
          {
            cwd: echoDir,
            env: childEnv({
              KOOPLA_HUB: hub.url,
              CONTROL_PORT: String(controlPort),
            }),
          },
        ),
      );
      locals[name] = {
        name,
        home,
        env,
        hub,
        proxy,
        echoDir,
        echo,
        controlPort,
      };
    }

    sinkDir = join(run.dir, "sink");
    await mkdir(sinkDir);
    await copyFile(
      join(fixtures, "sink", "koopla.json"),
      join(sinkDir, "koopla.json"),
    );
    sinkPort = await freePort();
    const sinkUrl = `http://127.0.0.1:${String(sinkPort)}/koopla`;
    await writeFile(join(sinkDir, ".env.local"), `KOOPLA_APP_URL=${sinkUrl}\n`);
    const pair = run.cli(
      await koopla(
        ["pair", "--hub", team.url, "--code", await team.createPairingCode()],
        {
          cwd: sinkDir,
          env: {
            KOOPLA_APP_URL: `http://127.0.0.1:${String(sinkPort)}/koopla`,
          },
        },
      ),
    );
    expect(pair.result).toMatchObject({ ok: true, app: "sink" });
    sink = run.track(
      Child.start(
        "sink",
        process.execPath,
        [join(fixtures, "sink", "app.ts")],
        {
          cwd: sinkDir,
          env: childEnv(),
        },
      ),
    );

    const ready = { ada: false, bo: false, sink: false };
    void local("ada")
      .echo.firstMatch(/^echo online$/)
      .then(() => (ready.ada = true));
    void local("bo")
      .echo.firstMatch(/^echo online$/)
      .then(() => (ready.bo = true));
    void sink.firstMatch(/^sink ready$/).then(() => (ready.sink = true));
    await until(
      "wait until both echos are online and sink serves",
      startMs,
      () =>
        Promise.resolve(
          ready.ada && ready.bo && ready.sink
            ? { done: true, value: undefined }
            : { done: false, seen: JSON.stringify(ready) },
        ),
      watched(),
    );
  });

  it("2. links each local hub's echo to the team hub as ada-echo and bo-echo", async () => {
    for (const name of ["ada", "bo"] as const) {
      const l = local(name);
      await link(l, await linkCode(name));
      const now = await reaches(l, "linked", `wait until ${name} is linked`);
      expect(now).toMatchObject({
        state: "linked",
        hub: l.proxy.url,
        link: name,
        apps: [
          { app: "echo", as: `${name}-echo`, online: true, session: true },
        ],
      });
    }
  });

  it("3. applies the local rule on Ada's hub and the team rules on the team hub", async () => {
    const ada = local("ada");
    const onAda = run.cli(
      await koopla(
        [
          "rules",
          "apply",
          join(fixtures, "rules/local"),
          "--hub",
          ada.hub.url,
          "--yes",
        ],
        {
          cwd: run.dir,
          env: ada.env,
        },
      ),
    );
    expect(onAda.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [{ rule: "echo-pings-locally", change: "added" }],
    });
    const onTeam = run.cli(
      await koopla(
        [
          "rules",
          "apply",
          join(fixtures, "rules/team"),
          "--hub",
          team.url,
          "--yes",
        ],
        {
          cwd: run.dir,
          env: teamEnv,
        },
      ),
    );
    expect(onTeam.result).toMatchObject({ ok: true, applied: true });
    expect(
      (onTeam.result["rules"] as { rule: string; change: string }[])
        .map((r) => [r.rule, r.change])
        .sort(),
    ).toEqual([
      ["ada-pings-to-sink", "added"],
      ["bo-pings-to-sink", "added"],
      ["ticks-to-ada", "added"],
    ]);
  });

  let adaPing = "";
  let adaPingEvent = "";
  let teamPingEvent = "";

  it("4. Ada's ping reaches the local rule and sink, and a tick reaches Ada's echo", async () => {
    const ada = local("ada");
    adaPing = "ada ping 1";
    adaPingEvent = (await ping(ada, adaPing)).id;
    const [locally] = await arrived(
      ada.echoDir,
      "echo-pings-locally",
      adaPing,
      "wait until Ada's echo records its ping",
    );
    expect(locally).toMatchObject({ attempt: 1, event: adaPingEvent });

    const [toSink] = await arrived(
      sinkDir,
      "ada-pings-to-sink",
      adaPing,
      "wait until sink records Ada's ping",
    );
    const onTeam = await eventsOf(team, "ada-echo", "ping.sent");
    expect(onTeam).toHaveLength(1);
    teamPingEvent = onTeam[0]?.id ?? "";
    expect(teamPingEvent).not.toBe(adaPingEvent);
    expect(toSink).toMatchObject({ attempt: 1, event: teamPingEvent });

    const ticked = await tick("tick 1");
    const [call] = await arrived(
      ada.echoDir,
      "ticks-to-ada",
      "tick 1",
      "wait until Ada's echo records the tick",
    );
    expect(call).toMatchObject({ attempt: 1, event: ticked.id });
  });

  it("5. Bo's echo got none of it, Bo's ping reaches sink, and mallory can't act for Ada", async () => {
    const bo = local("bo");
    expect(await outbox(bo.echoDir)).toEqual([]);
    await ping(bo, "bo ping 1");
    const [toSink] = await arrived(
      sinkDir,
      "bo-pings-to-sink",
      "bo ping 1",
      "wait until sink records Bo's ping",
    );
    const [boEvent] = await eventsOf(team, "bo-echo", "ping.sent");
    expect(toSink).toMatchObject({ attempt: 1, event: boEvent?.id });

    const code = (await (
      await team.request("POST", "/api/v1/pairing-codes", {
        body: { link: "mallory" },
      })
    ).json()) as PairingCode;
    const exchange = await team.request("POST", "/api/v1/links", {
      token: "",
      body: { code: code.code },
    });
    expect(exchange.status).toBe(201);
    const { secret, link: mallory } = (await exchange.json()) as LinkCreated;
    expect(mallory.name).toBe("mallory");
    const as = { token: secret };
    const echoManifest = JSON.parse(
      await readFile(join(fixtures, "echo", "koopla.json"), "utf8"),
    ) as Record<string, unknown>;
    const refused = {
      "an event of ada-echo": await team.request(
        "POST",
        "/api/v1/apps/ada-echo/events",
        {
          ...as,
          body: { event: "ping.sent", payload: { message: "from mallory" } },
        },
      ),
      "ada-echo's socket": await team.request(
        "GET",
        "/api/v1/apps/ada-echo/socket",
        as,
      ),
      "a manifest for ada-x": await team.request("POST", "/api/v1/manifests", {
        ...as,
        body: { ...echoManifest, app: "ada-x" },
      }),
      "the apps": await team.request("GET", "/api/v1/apps", as),
      "the rules": await team.request("GET", "/api/v1/rules", as),
      "the links": await team.request("GET", "/api/v1/links", as),
      "a link code": await team.request("POST", "/api/v1/pairing-codes", {
        ...as,
        body: { link: "eve" },
      }),
      "a replay": await team.request("POST", "/api/v1/replays/plan", {
        ...as,
        body: { select: { app: "ada-echo" }, against: "original" },
      }),
    };
    expect(
      Object.fromEntries(
        Object.entries(refused).map(([what, res]) => [what, res.status]),
      ),
    ).toEqual(
      Object.fromEntries(Object.keys(refused).map((what) => [what, 403])),
    );

    const sinkManifest = JSON.parse(
      await readFile(join(fixtures, "sink", "koopla.json"), "utf8"),
    ) as Record<string, unknown>;
    const reserved = await team.request("POST", "/api/v1/pairings", {
      token: "",
      body: {
        code: await team.createPairingCode(),
        manifest: { ...sinkManifest, app: "ada-echo" },
      },
    });
    expect(reserved.status).toBe(422);
    expect(((await reserved.json()) as Problem).code).toBe("app_id_reserved");
  });

  it("6. each event crossed once, upward, and a repeated forward is the same event", async () => {
    const ada = local("ada");
    const adaEvents = (await ada.hub.events("?limit=100")).events;
    expect(adaEvents.map((e) => [e.app, e.event, e.id])).toEqual([
      ["echo", "ping.sent", adaPingEvent],
    ]);
    expect(
      (await eventsOf(team, "ada-echo", "ping.sent")).map((e) => e.id),
    ).toEqual([teamPingEvent]);
    expect(
      (await outbox(ada.echoDir))
        .map((e) => [e.rule, (e.input as Message).message])
        .sort(),
    ).toEqual([
      ["echo-pings-locally", adaPing],
      ["ticks-to-ada", "tick 1"],
    ]);

    const again = await team.request("POST", "/api/v1/apps/ada-echo/events", {
      body: { event: "ping.sent", payload: { message: adaPing } },
      headers: { "Idempotency-Key": adaPingEvent },
    });
    expect(again.status).toBe(202);
    expect(((await again.json()) as EventReceipt).id).toBe(teamPingEvent);
    expect(
      (await eventsOf(team, "ada-echo", "ping.sent")).map((e) => e.id),
    ).toEqual([teamPingEvent]);
    expect(
      (
        await arrived(
          sinkDir,
          "ada-pings-to-sink",
          adaPing,
          "read sink's outbox",
        )
      ).length,
    ).toBe(1);
  });

  it("7. a dropped link interrupts the call in flight, holds the rest, and sends them once it's back", async () => {
    const ada = local("ada");
    await post(ada.controlPort, "/slow", { ms: 5_000 });
    const inFlight = (await tick("tick 2")).id;
    await until(
      "wait until the team hub sends tick 2 to ada-echo",
      deliveryMs,
      async () => {
        const d = await delivery(inFlight, "ticks-to-ada");
        return d.state === "sending"
          ? { done: true, value: d }
          : { done: false, seen: JSON.stringify(d) };
      },
      watched(),
    );
    await sleep(500);
    ada.proxy.cut();
    await post(ada.controlPort, "/slow", { ms: 0 });

    const interrupted = await until(
      "wait until the team hub records tick 2's call interrupted",
      deliveryMs,
      async () => {
        const d = await delivery(inFlight, "ticks-to-ada");
        return d.calls.length > 0
          ? { done: true, value: d }
          : { done: false, seen: JSON.stringify(d) };
      },
      watched(),
    );
    expect(interrupted.calls.map((c) => [c.attempt, c.outcome])).toEqual([
      [1, "interrupted"],
    ]);
    await reaches(ada, "reconnecting", "wait until Ada's link is reconnecting");
    const failing = await failingCalls("ada-echo");

    const later = [(await tick("tick 3")).id, (await tick("tick 4")).id];
    for (const id of later)
      await held(id, "wait until the tick is held for ada-echo");
    expect(await failingCalls("ada-echo")).toBe(failing);

    await ping(ada, "ada ping 2");
    await arrived(
      ada.echoDir,
      "echo-pings-locally",
      "ada ping 2",
      "wait until Ada's local rule runs offline",
    );
    await until(
      "wait until Ada's ping waits in the outbox",
      deliveryMs,
      async () => {
        const now = await status(ada);
        return now.outbox.waiting === 1
          ? { done: true, value: now }
          : { done: false, seen: JSON.stringify(now) };
      },
      watched(),
    );
    expect(await eventsOf(team, "ada-echo", "ping.sent")).toHaveLength(1);

    ada.proxy.resume();
    await reaches(
      ada,
      "linked",
      "wait until Ada's link is back with no command run",
    );
    for (const message of ["tick 3", "tick 4"]) {
      const calls = await arrived(
        ada.echoDir,
        "ticks-to-ada",
        message,
        `wait until Ada's echo records ${message}`,
      );
      expect(calls.map((c) => c.attempt)).toEqual([1]);
    }
    await arrived(
      sinkDir,
      "ada-pings-to-sink",
      "ada ping 2",
      "wait until sink records the waiting ping",
    );
    await until(
      "wait until Ada's outbox is empty",
      deliveryMs,
      async () => {
        const now = await status(ada);
        return now.outbox.waiting === 0
          ? { done: true, value: now }
          : { done: false, seen: JSON.stringify(now) };
      },
      watched(),
    );
    expect(await eventsOf(team, "ada-echo", "ping.sent")).toHaveLength(2);
    expect(
      await arrived(
        sinkDir,
        "ada-pings-to-sink",
        "ada ping 2",
        "read sink's outbox",
      ),
    ).toHaveLength(1);
  });

  it("8. an unlink leaves both hubs working, and a new link sends the held call", async () => {
    const ada = local("ada");
    const bo = local("bo");
    const unlinked = run.cli(
      await koopla(["daemon", "unlink", "--yes"], {
        cwd: run.dir,
        env: ada.env,
      }),
    );
    expect(unlinked.result).toMatchObject({
      ok: true,
      change: "unlinked",
      forced: false,
    });
    expect(await status(ada)).toMatchObject({
      state: "unlinked",
      reason: null,
    });
    states.ada.push("unlinked");

    const list = run.cli(
      await koopla(["links", "list", "--hub", team.url], {
        cwd: run.dir,
        env: teamEnv,
      }),
    );
    expect(list.result).toMatchObject({ ok: true });
    const names = (list.result["links"] as { name: string }[]).map(
      (l) => l.name,
    );
    expect(names).not.toContain("ada");
    expect(names).toContain("bo");

    await ping(ada, "ada ping 3");
    await arrived(
      ada.echoDir,
      "echo-pings-locally",
      "ada ping 3",
      "wait until Ada's local rule runs unlinked",
    );
    await ping(bo, "bo ping 2");
    await arrived(
      sinkDir,
      "bo-pings-to-sink",
      "bo ping 2",
      "wait until sink records Bo's second ping",
    );

    const waiting = (await tick("tick 5")).id;
    await held(waiting, "wait until tick 5 is held for ada-echo");
    expect(await eventsOf(team, "ada-echo", "ping.sent")).toHaveLength(2);

    await link(ada, await linkCode("ada"));
    await reaches(ada, "linked", "wait until Ada is linked again");
    const calls = await arrived(
      ada.echoDir,
      "ticks-to-ada",
      "tick 5",
      "wait until Ada's echo records tick 5",
    );
    expect(calls.map((c) => [c.attempt, c.event])).toEqual([[1, waiting]]);
  });

  it("9. only the local hubs open connections, on loopback, and links publish only websocket contracts", async () => {
    for (const l of [local("ada"), local("bo")]) {
      expect(l.proxy.accepted).toBeGreaterThan(0);
      const { url } = JSON.parse(
        await readFile(join(l.home, "hub.json"), "utf8"),
      ) as { url: string };
      expect(["127.0.0.1", "localhost", "[::1]"]).toContain(
        new URL(url).hostname,
      );
    }

    const app = await team.app("ada-echo");
    expect(app.transport).toEqual({ kind: "websocket" });
    const manifest = await team.request(
      "GET",
      `/api/v1/apps/ada-echo/manifests/${app.current.version}`,
    );
    expect(manifest.status).toBe(200);
    const { manifest: document } = (await manifest.json()) as {
      manifest: { transport: unknown };
    };
    expect(document.transport).toEqual({ kind: "websocket" });

    const exchange = await team.request("POST", "/api/v1/links", {
      token: "",
      body: {
        code: (
          (await (
            await team.request("POST", "/api/v1/pairing-codes", {
              body: { link: "carol" },
            })
          ).json()) as PairingCode
        ).code,
      },
    });
    const { secret } = (await exchange.json()) as LinkCreated;
    const sinkManifest = JSON.parse(
      await readFile(join(fixtures, "sink", "koopla.json"), "utf8"),
    ) as Record<string, unknown>;
    const http = await team.request("POST", "/api/v1/manifests", {
      token: secret,
      body: { ...sinkManifest, app: "carol-sink" },
    });
    expect(http.status).toBe(403);
  });

  it("10. Ada's link went linked, reconnecting, linked, unlinked, linked", () => {
    expect(states).toEqual({
      ada: ["linked", "reconnecting", "linked", "unlinked", "linked"],
      bo: ["linked"],
    });
  });
});
