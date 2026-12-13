import type { App, Call, KooplaOptions } from "@koopla/sdk";
import { describe, expect, it, vi } from "vitest";
import { ConsentStore, consentFile, type ConsentKey } from "../src/consent.js";
import { BridgeError, BridgeErrors } from "../src/errors.js";
import { generate } from "../src/generate.js";
import { run } from "../src/run.js";
import {
  FakePrompter,
  FakeScratch,
  FakeShortcuts,
  Folder,
  things,
} from "./support.js";

const config = {
  app: "mac",
  group: "Desktop",
  actions: {
    add_todo: {
      shortcut: "Add to Things",
      input: { type: "object" },
      output: { type: "string" },
    },
    echo: { shortcut: "Koopla Echo", idempotent: true },
  },
};

/** An SDK app that records what the bridge does with it. */
class FakeApp {
  readonly actions = new Map<
    string,
    (input: unknown, call: Call) => Promise<unknown>
  >();
  closed = false;
  connect = vi.fn(() => Promise.resolve());

  action(
    name: string,
    _schema: unknown,
    handle: (input: unknown, call: Call) => Promise<unknown>,
  ): void {
    this.actions.set(name, handle);
  }

  close(): void {
    this.closed = true;
  }
}

async function folderWithKooplaJson(
  extra: unknown = config,
  shortcuts = new FakeShortcuts(),
): Promise<Folder> {
  const files = Folder.of({ "koopla-shortcuts.json": extra });
  await generate({
    files,
    shortcuts,
    platform: "darwin",
    configPath: "koopla-shortcuts.json",
    check: false,
    out: () => undefined,
  });
  return files;
}

function start(
  files: Folder,
  extra: {
    env?: Record<string, string>;
    platform?: string;
    shortcuts?: FakeShortcuts;
    consent?: Folder;
  } = {},
) {
  const app = new FakeApp();
  const options: KooplaOptions[] = [];
  const lines: string[] = [];
  const stop = new AbortController();
  const consent = extra.consent ?? new Folder();
  const done = run({
    files,
    shortcuts: extra.shortcuts ?? new FakeShortcuts(),
    prompter: new FakePrompter(),
    store: new ConsentStore(consent, () => new Date(0)),
    scratch: new FakeScratch(),
    env: extra.env ?? {},
    platform: extra.platform ?? "darwin",
    configPath: "koopla-shortcuts.json",
    out: (line) => lines.push(line),
    signal: stop.signal,
    createApp: (o) => {
      options.push(o);
      return app as unknown as App;
    },
  });
  return { app, options, lines, stop, done, consent };
}

describe("run: starting", () => {
  it("joins the hub with koopla.json and the token, serves each action, and stops on the signal", async () => {
    const files = await folderWithKooplaJson();
    const { app, options, lines, stop, done } = start(files, {
      env: { KOOPLA_HUB: "http://hub.test:7400", KOOPLA_TOKEN: "kpl_live_x" },
    });
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });

    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      name: "mac",
      hub: "http://hub.test:7400",
      token: "kpl_live_x",
      manifest: JSON.parse(files.files.get("koopla.json") ?? "") as unknown,
    });
    expect([...app.actions.keys()]).toEqual(["add_todo", "echo"]);
    await vi.waitFor(() => {
      expect(lines).toEqual(["✓ mac 0.1.0 serves 2 actions through Shortcuts"]);
    });
    expect(app.closed).toBe(false);

    stop.abort();
    await done;
    expect(app.closed).toBe(true);
  });

  it("joins the SDK's default hub when KOOPLA_HUB is unset", async () => {
    const files = await folderWithKooplaJson();
    const { options, stop, done, app } = start(files);
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });
    expect(options[0]?.hub).toBe("http://localhost:7400");
    expect(options[0]).not.toHaveProperty("token");
    stop.abort();
    await done;
  });

  it("serves the action, asking about the rule the first time (the gate is wired)", async () => {
    const files = await folderWithKooplaJson();
    const { app, stop, done } = start(files);
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });
    const call: Call = {
      id: "call_1",
      attempt: 1,
      rule: "todo-on-order",
      event: "evt_1",
      signal: new AbortController().signal,
    };
    await expect(
      app.actions.get("add_todo")?.({ title: "x" }, call),
    ).rejects.toMatchObject({
      code: 503,
      data: { reason: "consent_pending" },
    });
    stop.abort();
    await done;
  });

  it("refuses with koopla_json_stale when koopla.json is missing", async () => {
    const files = Folder.of({ "koopla-shortcuts.json": config });
    const { done, app } = start(files);
    await expect(done).rejects.toMatchObject({ code: "koopla_json_stale" });
    expect(app.connect).not.toHaveBeenCalled();
  });

  it("refuses with koopla_json_stale, naming what differs, when the config changed", async () => {
    const files = await folderWithKooplaJson();
    files.files.set(
      "koopla-shortcuts.json",
      JSON.stringify({ ...config, group: "Mac" }),
    );
    const { done, app } = start(files);
    const error = (await done.catch((e: unknown) => e)) as BridgeError;
    expect(error.code).toBe("koopla_json_stale");
    expect(error.message).toBe(
      "koopla.json is out of date with koopla-shortcuts.json: group changed. Run koopla-shortcuts generate, then start run again.",
    );
    expect(app.connect).not.toHaveBeenCalled();
  });

  it("ignores a change in the version, which a person owns", async () => {
    const files = await folderWithKooplaJson();
    const manifest = JSON.parse(files.files.get("koopla.json") ?? "") as Record<
      string,
      unknown
    >;
    manifest["version"] = "3.1.4";
    files.files.set("koopla.json", JSON.stringify(manifest));
    const { app, stop, done, lines } = start(files);
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(lines[0]).toContain("mac 3.1.4 serves");
    });
    stop.abort();
    await done;
  });

  it("refuses with shortcut_missing for each shortcut that is gone", async () => {
    const files = await folderWithKooplaJson();
    const { done, app } = start(files, { shortcuts: new FakeShortcuts([]) });
    const error = (await done.catch((e: unknown) => e)) as BridgeErrors;
    expect(error).toBeInstanceOf(BridgeErrors);
    expect(error.errors.map((e) => e.code)).toEqual([
      "shortcut_missing",
      "shortcut_missing",
    ]);
    expect(app.connect).not.toHaveBeenCalled();
  });

  it("refuses with consent_invalid when the consent file is broken", async () => {
    const files = await folderWithKooplaJson();
    const { done, app } = start(files, {
      consent: new Folder(new Map([[consentFile, "{"]])),
    });
    await expect(done).rejects.toMatchObject({ code: "consent_invalid" });
    expect(app.connect).not.toHaveBeenCalled();
  });

  it("refuses with platform_unsupported anywhere but a Mac, before reading anything", async () => {
    const shortcuts = new FakeShortcuts();
    const { done } = start(new Folder(), { platform: "win32", shortcuts });
    await expect(done).rejects.toMatchObject({ code: "platform_unsupported" });
    expect(shortcuts.listed).toBe(0);
  });

  it("serves a call with a decision already made, with nothing to ask", async () => {
    const files = await folderWithKooplaJson();
    const consent = new Folder();
    const key: ConsentKey = {
      hub: "http://localhost:7400",
      app: "mac",
      rule: "r",
      action: "echo",
      shortcut: things.identifier,
    };
    const shortcuts = new FakeShortcuts([
      { name: "Koopla Echo", identifier: things.identifier },
      { name: "Add to Things", identifier: "OTHER" },
    ]);
    await new ConsentStore(consent, () => new Date(0)).record(
      key,
      "allow",
      "terminal",
    );
    const { app, stop, done } = start(files, { consent, shortcuts });
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });
    const call: Call = {
      id: "call_1",
      attempt: 1,
      rule: "r",
      event: undefined,
      signal: new AbortController().signal,
    };
    expect(await app.actions.get("echo")?.({}, call)).toBeNull();
    expect(shortcuts.runs).toHaveLength(1);
    stop.abort();
    await done;
  });
});
