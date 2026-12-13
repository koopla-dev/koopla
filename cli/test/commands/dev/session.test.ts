// koopla dev's loop (ADR-0036 §5, §9, §10): a scripted stream and keys on
// the machine's clock, the frames read back as grids, and the effects the
// keys ask for: a replay, the sign-in link, the editor.
import { join } from "node:path";
import type { App, AppList } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { rulesFolder, applyFolder } from "../../../src/commands/dev/rules.js";
import { runSession } from "../../../src/commands/dev/session.js";
import { HubClient } from "../../../src/hub/index.js";
import { createUi, detectModes, type Grid } from "../../../src/kit/index.js";
import { cleanApps, tempDir, write } from "../../support/apps.js";
import { DevApi, DEV_URL, SIGN_IN_SECRET } from "../../support/dev-api.js";
import { DEV_TOKEN, DevMachine } from "../../support/dev-hub.js";
import { gridText } from "../../support/grid.js";
import { FakeChild, fakeHost } from "../../support/host.js";
import type { Route } from "../../support/hub.js";
import { item, replayHub } from "../../support/replay-hub.js";
import { LOOK } from "./board.js";
import { T0, app } from "./fixtures.js";
import { failed } from "./world.js";

const RULE = [
  "rule: invoice-on-order",
  "on: shop.order.paid",
  "call: invoicer.create_invoice",
  "map:",
  "  order: $.id",
  "",
].join("\n");

const machines: DevMachine[] = [];
afterAll(() => {
  for (const m of machines) m.remove();
  cleanApps();
});

interface Frame {
  readonly at: number;
  readonly text: string;
}

/** The last frame painted at or before at. */
function frameAt(frames: readonly Frame[], at: number): string {
  const found = frames.filter((f) => f.at <= at).at(-1);
  if (found === undefined) throw new Error(`no frame by ${String(at)}`);
  return found.text;
}

describe("the session", () => {
  it("streams, replays, opens the dashboard signed in, and edits a rule", async () => {
    const m = new DevMachine();
    machines.push(m);
    m.clock = T0;
    const owner = m.runningHub(join(m.tmp, "koopla-dev-AbC123"), 7400);
    const shop: App = app("shop");
    const apps: AppList = { apps: [shop] };
    const replays = replayHub({
      url: DEV_URL,
      plan: [item(1)],
      reads: [{ progress: { delivered: 1 } }],
    });
    const routes: Record<string, Route> = {
      "/api/v1/apps": { status: 200, body: apps },
    };
    for (const [url, route] of Object.entries(replays.routes))
      if (url.includes("/api/v1/replays"))
        routes[url.slice(DEV_URL.length)] = route;
    const api = new DevApi(m, { routes });

    const root = tempDir();
    write(root, join("rules", "invoice.yaml"), RULE);
    const host = fakeHost({
      stdinTTY: true,
      stdoutTTY: true,
      stderrTTY: true,
      columns: 160,
      rows: 44,
      cwd: root,
      homedir: m.homedir,
      env: { LANG: "en_US.UTF-8", TZ: "UTC", VISUAL: "code" },
      fetch: api.fetch,
      now: () => m.clock,
      sleep: m.sleep,
      spawn: () => {
        const child = new FakeChild({ pid: 7070 });
        setImmediate(() => {
          child.exit(0);
        });
        return child;
      },
    });
    const modes = detectModes({
      json: false,
      noColor: false,
      env: host.env,
      stdout: host.stdout,
      stderr: host.stderr,
      stdin: host.stdin,
    });
    const session = createUi({
      stdout: host.stdout,
      stderr: host.stderr,
      stdin: host.stdin,
      modes,
      version: "0.1.0",
      runner: "npx koopla",
      yes: false,
      flags: {},
      signal: host.signal,
      format: { kind: "text" },
    });
    const client = new HubClient(DEV_URL, {
      fetch: host.fetch,
      signal: host.signal,
      command: "dev",
      token: DEV_TOKEN,
    });
    const folder = rulesFolder(root, m.homedir);
    const loaded = await applyFolder(client, folder);

    const frames: Frame[] = [];
    const at = (s: number): number => T0 + s * 1000;
    m.after(1_000, () => {
      api.send({ type: "activity", events: [failed] });
    });
    m.after(5_000, () => {
      host.terminal.type("r");
    });
    m.after(8_000, () => {
      host.terminal.type("o");
    });
    m.after(11_000, () => {
      host.terminal.type("3");
    });
    m.after(12_000, () => {
      host.terminal.type("e");
    });
    m.after(15_000, () => {
      host.terminal.type("qq");
    });

    const end = await runSession({
      host: {
        ui: session.ui,
        cwd: root,
        now: host.now,
        sleep: host.sleep,
        signal: host.signal,
        spawn: host.spawn,
        terminal: host.terminal,
        watch: host.watch,
        openBrowser: host.openBrowser,
      },
      client,
      folder,
      config: {
        hub: DEV_URL,
        joined: true,
        paired: null,
        editor: true,
        opener: true,
        now: m.clock,
      },
      view: "screen",
      canGrow: true,
      look: LOOK,
      editor: ["code"],
      hub: "localhost:7400",
      startedIn: "~/invoicer",
      child: null,
      loaded,
      painted: (grid: Grid) => {
        frames.push({ at: m.clock, text: gridText(grid, { color: false }) });
      },
    });
    session.close();

    expect(end).toEqual({ kind: "quit", code: 0 });

    // The stream's failed event and the apps read are on screen.
    const streamed = frameAt(frames, at(4.9));
    expect(streamed).toContain("koopla dev");
    expect(streamed).toContain("● shop");
    expect(streamed).toContain("budget.add_row");

    // r: one replay of the selected app, against the current rules.
    const started = api.requests.filter(
      (r) => r.method === "POST" && r.url === `${DEV_URL}/api/v1/replays`,
    );
    expect(started.map((r) => r.body)).toEqual([
      { select: { app: "shop" }, against: "current" },
    ]);
    expect(
      api.requests.some((r) =>
        r.url.startsWith(`${DEV_URL}/api/v1/replays/rpl_`),
      ),
      "it polls the replay",
    ).toBe(true);

    // o: the browser gets the sign-in fragment; the toast never shows it.
    expect(host.opened).toEqual([
      `${DEV_URL}/apps/shop#sign-in=${SIGN_IN_SECRET}`,
    ]);
    const toasted = frameAt(frames, at(10.9));
    expect(toasted).toContain("localhost:7400/apps/shop");
    for (const frame of frames)
      expect(frame.text).not.toContain(SIGN_IN_SECRET);
    for (const written of host.terminal.frames)
      expect(written).not.toContain(SIGN_IN_SECRET);

    // e: the editor on the rule's line, the screen left and entered again.
    expect(host.children.map((c) => [c.command, c.args])).toEqual([
      ["code", ["--goto", `${join(root, "rules", "invoice.yaml")}:1`]],
    ]);
    expect(host.children[0]?.options).toMatchObject({ stdio: "inherit" });
    expect(host.terminal.events).toEqual(["enter", "leave", "enter", "leave"]);
    const repainted = frames.filter((f) => f.at >= at(12));
    expect(repainted.length, "a full repaint after the editor").toBeGreaterThan(
      0,
    );

    // The stream was opened once and closed at the end.
    expect(api.connections).toBe(1);
    expect(owner.exitCode).toBeUndefined();
  });
});
