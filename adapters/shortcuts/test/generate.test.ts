import { checkManifest } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import { BridgeError, BridgeErrors } from "../src/errors.js";
import { actionName, generate } from "../src/generate.js";
import { echo, FakeShortcuts, Folder, things } from "./support.js";

const config = {
  app: "mac",
  group: "Desktop",
  actions: {
    add_todo: {
      shortcut: "Add to Things",
      input: {
        type: "object",
        required: ["title"],
        properties: { title: { type: "string" } },
        additionalProperties: false,
      },
      output: { type: "string" },
    },
    echo: { shortcut: "Koopla Echo", idempotent: true },
  },
};

function folder(c: unknown = config): Folder {
  return Folder.of({ "koopla-shortcuts.json": c });
}

async function generated(
  files: Folder,
  extra: { check?: boolean; platform?: string; shortcuts?: FakeShortcuts } = {},
): Promise<string[]> {
  const lines: string[] = [];
  await generate({
    files,
    shortcuts: extra.shortcuts ?? new FakeShortcuts(),
    platform: extra.platform ?? "darwin",
    configPath: "koopla-shortcuts.json",
    check: extra.check ?? false,
    out: (line) => lines.push(line),
  });
  return lines;
}

async function failed(
  files: Folder,
  extra: Parameters<typeof generated>[1] = {},
): Promise<unknown> {
  try {
    await generated(files, extra);
  } catch (error) {
    return error;
  }
  throw new Error("generate did not fail");
}

describe("generate", () => {
  it("writes koopla.json at version 0.1.0, and says what it wrote", async () => {
    const files = folder();
    const lines = await generated(files);

    const text = files.files.get("koopla.json") ?? "";
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "version": "0.1.0",');
    expect(checkManifest(JSON.parse(text)).ok).toBe(true);
    expect(lines).toEqual([
      "✓ Wrote koopla.json: mac 0.1.0, 2 actions from koopla-shortcuts.json",
      "  add_todo  Add to Things",
      "  echo      Koopla Echo",
    ]);
  });

  it("writes nothing when koopla.json already says the same", async () => {
    const files = folder();
    await generated(files);
    files.written.length = 0;
    const lines = await generated(files);
    expect(files.written).toEqual([]);
    expect(lines[0]).toBe(
      "✓ koopla.json is up to date: mac 0.1.0, 2 actions from koopla-shortcuts.json",
    );
  });

  it("keeps the version a person set, and warns when the contract changed under it", async () => {
    const files = folder();
    await generated(files);
    const manifest = JSON.parse(files.files.get("koopla.json") ?? "") as Record<
      string,
      unknown
    >;
    manifest["version"] = "2.0.0";
    files.files.set("koopla.json", JSON.stringify(manifest));
    files.files.set(
      "koopla-shortcuts.json",
      JSON.stringify({
        ...config,
        actions: { ...config.actions, echo: { shortcut: "Koopla Echo" } },
      }),
    );

    const lines = await generated(files);
    expect(lines[0]).toBe(
      "! koopla.json changed but version is still 2.0.0. If a hub already has 2.0.0, bump it (major if callers break; koopla test tells you).",
    );
    expect(JSON.parse(files.files.get("koopla.json") ?? "")).toMatchObject({
      version: "2.0.0",
    });
  });

  it("--check writes nothing, and passes when koopla.json is current", async () => {
    const files = folder();
    await generated(files);
    files.written.length = 0;
    const lines = await generated(files, { check: true });
    expect(lines[0]).toContain("✓ koopla.json is up to date");
    expect(files.written).toEqual([]);
  });

  it("--check fails with koopla_json_stale, naming what differs", async () => {
    const files = folder();
    await generated(files);
    files.files.set(
      "koopla-shortcuts.json",
      JSON.stringify({ ...config, group: "Mac" }),
    );
    const error = (await failed(files, { check: true })) as BridgeError;
    expect(error.code).toBe("koopla_json_stale");
    expect(error.message).toBe(
      "koopla.json is out of date with koopla-shortcuts.json: group changed. Run koopla-shortcuts generate.",
    );
  });

  it("--check fails when koopla.json doesn't exist", async () => {
    const error = (await failed(folder(), { check: true })) as BridgeError;
    expect(error.message).toBe(
      "koopla.json doesn't exist. Run koopla-shortcuts generate.",
    );
  });

  it("lists the Mac's shortcuts with a suggested name when the config lists no action", async () => {
    const error = (await failed(folder({ app: "mac", actions: {} }), {
      shortcuts: new FakeShortcuts([
        things,
        echo,
        { name: "日本語", identifier: "X" },
      ]),
    })) as BridgeError;
    expect(error.code).toBe("actions_missing");
    expect(error.message.split("\n")).toEqual([
      'koopla-shortcuts.json lists no actions. Add the shortcuts to expose under "actions", for example:',
      "  add_to_things                   Add to Things",
      "  koopla_echo                     Koopla Echo",
      "  (write a name)                  日本語",
    ]);
  });

  it("says so when this Mac has no shortcuts", async () => {
    const error = (await failed(folder({ app: "mac", actions: {} }), {
      shortcuts: new FakeShortcuts([]),
    })) as BridgeError;
    expect(error.message).toContain("(this Mac has no shortcuts)");
  });

  it("reports every shortcut that is not on this Mac as shortcut_missing", async () => {
    const error = (await failed(folder(), {
      shortcuts: new FakeShortcuts([]),
    })) as BridgeErrors;
    expect(error).toBeInstanceOf(BridgeErrors);
    expect(error.errors.map((e) => [e.code, e.action])).toEqual([
      ["shortcut_missing", "add_todo"],
      ["shortcut_missing", "echo"],
    ]);
    expect(error.errors[0]?.message).toContain('"Add to Things"');
  });

  it("reports a schema the spec refuses as manifest_invalid, naming the action", async () => {
    const error = (await failed(
      folder({
        app: "mac",
        actions: {
          add_todo: {
            shortcut: "Add to Things",
            input: { type: "object", pattern: "(?<=a)b" },
          },
        },
      }),
    )) as BridgeErrors;
    expect(error.errors[0]).toMatchObject({
      code: "manifest_invalid",
      action: "add_todo",
    });
  });

  it("fails with config_invalid for a missing or broken config", async () => {
    expect(((await failed(new Folder())) as BridgeError).code).toBe(
      "config_invalid",
    );
    expect(((await failed(folder({ app: 1 }))) as BridgeError).code).toBe(
      "config_invalid",
    );
  });

  it("fails with platform_unsupported anywhere but a Mac, reading nothing", async () => {
    const shortcuts = new FakeShortcuts();
    const error = (await failed(folder(), {
      platform: "linux",
      shortcuts,
    })) as BridgeError;
    expect(error.code).toBe("platform_unsupported");
    expect(error.message).toBe(
      "koopla-shortcuts generate needs macOS: this is linux. Shortcuts is how it reaches the apps on a Mac.",
    );
    expect(shortcuts.listed).toBe(0);
  });
});

describe("actionName", () => {
  it.each([
    ["Add to Things", "add_to_things"],
    ["Koopla Echo", "koopla_echo"],
    ["Café Order #2", "cafe_order_2"],
    ["HTTPServer Start", "http_server_start"],
    ["2 Fast", undefined],
    ["日本語", undefined],
  ])("%j → %s", (text, name) => {
    expect(actionName(text)).toBe(name);
  });
});
