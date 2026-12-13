import { describe, expect, it } from "vitest";
import {
  ConsentStore,
  consentFile,
  kooplaHome,
  type ConsentKey,
} from "../src/consent.js";
import { BridgeError } from "../src/errors.js";
import { Folder } from "./support.js";

const key: ConsentKey = {
  hub: "http://127.0.0.1:7777",
  app: "mac",
  rule: "todo-on-order",
  action: "add_todo",
  shortcut: "6C3E1F2A-0000-4000-8000-000000000001",
};

const at = new Date("2026-12-13T16:40:02.000Z");

function store(folder = new Folder()): { store: ConsentStore; folder: Folder } {
  return { store: new ConsentStore(folder, () => at), folder };
}

describe("ConsentStore", () => {
  it("has no decision before anyone decides, and no file", async () => {
    const { store: s, folder } = store();
    expect(await s.lookup(key)).toBeUndefined();
    expect(folder.written).toEqual([]);
  });

  it("records a decision as ADR-0039 §5.4 lays it out", async () => {
    const { store: s, folder } = store();
    await s.record(key, "allow", "dialog", "Add to Things");
    expect(JSON.parse(folder.files.get(consentFile) ?? "")).toEqual({
      version: 1,
      decisions: [
        {
          ...key,
          name: "Add to Things",
          decision: "allow",
          decidedAt: "2026-12-13T16:40:02.000Z",
          via: "dialog",
        },
      ],
    });
    expect(await s.lookup(key)).toBe("allow");
  });

  it("replaces an earlier decision for the same key", async () => {
    const { store: s } = store();
    await s.record(key, "allow", "dialog");
    await s.record(key, "deny", "terminal");
    expect(await s.entries()).toHaveLength(1);
    expect(await s.lookup(key)).toBe("deny");
  });

  it.each([
    ["another hub", { hub: "http://hub.test:7400" }],
    ["another app", { app: "other" }],
    ["another rule", { rule: "todo-on-refund" }],
    ["another action", { action: "other_action" }],
    ["another shortcut with the same name", { shortcut: "NEW-IDENTIFIER" }],
  ])("asks again for %s", async (_name, change) => {
    const { store: s } = store();
    await s.record(key, "allow", "dialog");
    expect(await s.lookup({ ...key, ...change })).toBeUndefined();
  });

  it("revokes every decision for a rule's action, whatever the shortcut", async () => {
    const { store: s } = store();
    await s.record(key, "allow", "dialog");
    await s.record({ ...key, shortcut: "OLD" }, "deny", "terminal");
    await s.record({ ...key, rule: "other-rule" }, "allow", "dialog");
    const match = {
      hub: key.hub,
      app: key.app,
      rule: key.rule,
      action: key.action,
    };

    expect(await s.revoke(match)).toBe(2);
    expect(await s.lookup(key)).toBeUndefined();
    expect(await s.lookup({ ...key, rule: "other-rule" })).toBe("allow");
    expect(await s.revoke(match)).toBe(0);
  });

  it("keeps both answers when two arrive together", async () => {
    const { store: s } = store();
    await Promise.all([
      s.record(key, "allow", "dialog"),
      s.record({ ...key, rule: "other-rule" }, "deny", "dialog"),
    ]);
    expect(await s.entries()).toHaveLength(2);
  });

  it.each([
    ["not JSON", "{"],
    ["the wrong version", JSON.stringify({ version: 2, decisions: [] })],
    [
      "a decision that is neither allow nor deny",
      JSON.stringify({
        version: 1,
        decisions: [{ ...key, decision: "yes", decidedAt: "x", via: "dialog" }],
      }),
    ],
    [
      "an unknown member",
      JSON.stringify({ version: 1, decisions: [], extra: true }),
    ],
  ])("refuses %s with consent_invalid, never allowing", async (_name, text) => {
    const { store: s } = store(new Folder(new Map([[consentFile, text]])));
    const error = (await s.lookup(key).catch((e: unknown) => e)) as BridgeError;
    expect(error).toBeInstanceOf(BridgeError);
    expect(error.code).toBe("consent_invalid");
    expect(error.message).toContain("Nothing is allowed until it is fixed");
  });
});

describe("kooplaHome", () => {
  it("is KOOPLA_HOME when set, and the macOS folder otherwise", () => {
    expect(kooplaHome({ KOOPLA_HOME: "/tmp/k" }, "/Users/me")).toBe("/tmp/k");
    expect(kooplaHome({}, "/Users/me")).toBe(
      "/Users/me/Library/Application Support/Koopla",
    );
    expect(kooplaHome({ KOOPLA_HOME: "" }, "/Users/me")).toBe(
      "/Users/me/Library/Application Support/Koopla",
    );
  });
});
