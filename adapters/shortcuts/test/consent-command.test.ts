import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { consent, type ConsentAction } from "../src/consent-command.js";
import { ConsentStore, type ConsentKey } from "../src/consent.js";
import { BridgeErrors, UsageError } from "../src/errors.js";
import { FakeShortcuts, Folder, things } from "./support.js";

const config: Config = {
  app: "mac",
  actions: {
    add_todo: { shortcut: "Add to Things" },
    gone: { shortcut: "Not Here" },
  },
};

const hub = "http://127.0.0.1:7777";
const key: ConsentKey = {
  hub,
  app: "mac",
  rule: "todo-on-order",
  action: "add_todo",
  shortcut: things.identifier,
};

function setup() {
  const store = new ConsentStore(
    new Folder(),
    () => new Date("2026-12-13T16:40:02.000Z"),
  );
  const lines: string[] = [];
  const shortcuts = new FakeShortcuts();
  const run = (
    command: ConsentAction,
    extra: { rule?: string; action?: string; platform?: string } = {},
  ) =>
    consent({
      command,
      config,
      configPath: "koopla-shortcuts.json",
      store,
      shortcuts,
      platform: extra.platform ?? "darwin",
      hub,
      out: (line) => lines.push(line),
      ...(extra.rule === undefined ? {} : { rule: extra.rule }),
      ...(extra.action === undefined ? {} : { action: extra.action }),
    });
  return { store, lines, shortcuts, run };
}

describe("consent list", () => {
  it("says so when nobody has decided", async () => {
    const { run, lines } = setup();
    await run("list");
    expect(lines).toEqual([
      "No decisions for mac on this Mac yet. A rule asks the first time it acts here.",
    ]);
  });

  it("lists this app's decisions with their shortcut, hub, time and how they were made", async () => {
    const { run, lines, store } = setup();
    await store.record(key, "allow", "dialog", "Add to Things");
    await store.record(
      { ...key, rule: "other", shortcut: "ID2" },
      "deny",
      "terminal",
    );
    await store.record({ ...key, app: "other-app" }, "allow", "dialog");
    await run("list");
    expect(lines).toEqual([
      "✓ allow  todo-on-order  add_todo  Add to Things  127.0.0.1:7777  2026-12-13 16:40 UTC, dialog",
      "✕ deny   other  add_todo  ID2  127.0.0.1:7777  2026-12-13 16:40 UTC, terminal",
      "",
      "To change a decision, run:",
      "  koopla-shortcuts consent allow <rule> <action>",
      "  koopla-shortcuts consent deny <rule> <action>",
      "  koopla-shortcuts consent revoke <rule> <action>",
    ]);
  });

  it("works on any platform: it only reads the file", async () => {
    const { run, shortcuts } = setup();
    await run("list", { platform: "linux" });
    expect(shortcuts.listed).toBe(0);
  });
});

describe("consent allow and deny", () => {
  it("records an allow against the shortcut's identifier, via the terminal", async () => {
    const { run, lines, store } = setup();
    await run("allow", { rule: "todo-on-order", action: "add_todo" });
    expect(await store.lookup(key)).toBe("allow");
    expect((await store.entries())[0]).toMatchObject({
      via: "terminal",
      name: "Add to Things",
    });
    expect(lines).toEqual([
      "✓ Allowed. Rule todo-on-order may run Add to Things (add_todo) on this Mac.",
    ]);
  });

  it("records a deny, and a deny replaces an allow", async () => {
    const { run, lines, store } = setup();
    await run("allow", { rule: "todo-on-order", action: "add_todo" });
    await run("deny", { rule: "todo-on-order", action: "add_todo" });
    expect(await store.lookup(key)).toBe("deny");
    expect(lines[1]).toBe(
      "✓ Denied. Rule todo-on-order may not run Add to Things (add_todo) on this Mac.",
    );
  });

  it("needs a rule and an action", async () => {
    const { run } = setup();
    await expect(run("allow")).rejects.toThrow(UsageError);
    await expect(run("allow", { rule: "r" })).rejects.toThrow(
      "consent allow needs a rule and an action",
    );
  });

  it("refuses an action the config doesn't list, naming the ones it does", async () => {
    const { run } = setup();
    await expect(run("allow", { rule: "r", action: "nope" })).rejects.toThrow(
      'has no action "nope". It has: add_todo, gone',
    );
  });

  it("refuses when the action's shortcut is not on this Mac", async () => {
    const { run } = setup();
    const error = await run("allow", { rule: "r", action: "gone" }).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: "shortcut_missing", action: "gone" });
    expect(error).not.toBeInstanceOf(BridgeErrors);
  });

  it("needs a Mac to find the shortcut", async () => {
    const { run, store } = setup();
    await expect(
      run("allow", { rule: "r", action: "add_todo", platform: "linux" }),
    ).rejects.toMatchObject({ code: "platform_unsupported" });
    expect(await store.entries()).toEqual([]);
  });
});

describe("consent revoke", () => {
  it("removes the decision so the rule asks again", async () => {
    const { run, lines, store } = setup();
    await store.record(key, "allow", "dialog");
    await run("revoke", { rule: "todo-on-order", action: "add_todo" });
    expect(await store.lookup(key)).toBeUndefined();
    expect(lines).toEqual([
      "✓ Revoked. Rule todo-on-order asks again the next time it runs add_todo.",
    ]);
  });

  it("says when there was nothing to revoke", async () => {
    const { run, lines } = setup();
    await run("revoke", { rule: "r", action: "add_todo" });
    expect(lines).toEqual([
      "! No decision for rule r and add_todo on this Mac.",
    ]);
  });

  it("works on any platform: it needs no shortcut", async () => {
    const { run, store } = setup();
    await store.record(key, "allow", "dialog");
    await run("revoke", {
      rule: "todo-on-order",
      action: "add_todo",
      platform: "linux",
    });
    expect(await store.lookup(key)).toBeUndefined();
  });
});
