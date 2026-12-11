// manifest/drift.ts on copies of the fixture apps (ADR-0021 §11.8 step 2):
// drift is exactly what `koopla init --yes` would change in koopla.json.
import { afterAll, describe, expect, it, vi } from "vitest";
import { init } from "../../src/commands/init/index.js";
import { detailPlain } from "../../src/commands/shared/plan.js";
import type { JsonObject } from "../../src/kit/index.js";
import { driftOf, type Drift } from "../../src/manifest/index.js";
import {
  addSdk,
  cleanApps,
  copyApp,
  edit,
  read,
  remove,
  runInit,
  tempDir,
  write,
} from "../support/apps.js";
import { capture } from "../support/modes.js";

afterAll(cleanApps);
// Each check builds a TypeScript program over a real app: seconds, not ms.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORDERS = "src/orders.ts";

/**
 * express-orders after a first koopla init that takes the question's
 * defaults. --yes alone would add no route (ADR-0014 §5), so they're named.
 */
async function initialised(): Promise<string> {
  const app = copyApp("express-orders");
  expect(
    await runInit(app, [
      "--actions",
      "create_order,get_order",
      "--yes",
      "--no-install",
    ]),
  ).toBe(0);
  return app;
}

function manifestOf(app: string): JsonObject {
  return JSON.parse(read(app, "koopla.json")) as JsonObject;
}

async function driftIn(app: string): Promise<Drift> {
  return driftOf(app, manifestOf(app));
}

/** The koopla.json part of koopla init --dry-run --yes --json's changes. */
async function initChanges(app: string): Promise<unknown[]> {
  const { host } = await capture(
    ["init", "--dry-run", "--yes", "--json"],
    "json",
    { commands: [init], cwd: () => app },
  );
  const out = JSON.parse(host.text("stdout")) as {
    changes: { kind: string }[];
  };
  return out.changes.filter((c) =>
    ["action", "event", "schema"].includes(c.kind),
  );
}

/** driftOf's changes in init's --json shape, worded by detailPlain. */
function asInitChanges(drift: Drift): unknown[] {
  if (drift.status !== "behind") return [];
  return drift.changes.map((change) => ({
    kind: change.kind,
    name: change.name,
    change: change.change,
    ...(change.details.length > 0
      ? { details: change.details.map(detailPlain) }
      : {}),
  }));
}

/** Holds driftOf and init --dry-run --yes equal on an app's current state. */
async function expectEquivalent(app: string): Promise<Drift> {
  const drift = await driftIn(app);
  expect(asInitChanges(drift)).toEqual(await initChanges(app));
  return drift;
}

describe("driftOf: current and behind", () => {
  it("an unchanged app is current", async () => {
    const app = await initialised();
    expect(await expectEquivalent(app)).toEqual({ status: "current" });
  });

  it("a changed type is behind, naming the entry and its details; init clears it", async () => {
    const app = await initialised();
    edit(app, ORDERS, "  total: number;", "  total: string;");
    const drift = await expectEquivalent(app);
    expect(drift.status).toBe("behind");
    expect(asInitChanges(drift)).toEqual([
      {
        kind: "schema",
        name: "Order",
        change: "changed",
        details: ["total is now string, was number"],
      },
    ]);
    expect(await runInit(app, ["--yes", "--no-install"])).toBe(0);
    expect(await expectEquivalent(app)).toEqual({ status: "current" });
  });

  it("an action the SDK declares that koopla.json lacks is added, with its origin", async () => {
    const app = await initialised();
    addSdk(app, { zod: "^4.0.0" });
    write(
      app,
      "src/koopla.ts",
      [
        'import { koopla } from "@koopla/sdk";',
        'import { z } from "zod";',
        "",
        'export const app = koopla({ name: "orders-api" });',
        "",
        "/** Archives an order. */",
        "app.action(",
        '  "archive_order",',
        "  z.object({ id: z.string() }),",
        "  async (input) => ({ id: input.id, archived: true }),",
        ");",
        "",
      ].join("\n"),
    );
    const drift = await expectEquivalent(app);
    if (drift.status !== "behind") throw new Error(drift.status);
    expect(drift.changes).toEqual([
      expect.objectContaining({
        kind: "action",
        name: "archive_order",
        change: "added",
        origin: expect.objectContaining({
          kind: "sdk",
          file: "src/koopla.ts",
          line: 7,
        }) as unknown,
      }),
    ]);
  });

  it("a schema nothing uses any more is removed", async () => {
    const app = await initialised();
    const manifest = manifestOf(app);
    write(
      app,
      "koopla.json",
      `${JSON.stringify(
        {
          ...manifest,
          schemas: {
            ...(manifest["schemas"] as JsonObject),
            Category: { type: "string" },
          },
        },
        null,
        2,
      )}\n`,
    );
    const drift = await expectEquivalent(app);
    expect(asInitChanges(drift)).toEqual([
      { kind: "schema", name: "Category", change: "removed" },
    ]);
  });
});

describe("driftOf: what isn't drift", () => {
  it("a hand-added keyword, such as format", async () => {
    const app = await initialised();
    const text = read(app, "koopla.json");
    const placed = '"placedAt": {\n          "type": "string"';
    expect(text).toContain(placed);
    write(
      app,
      "koopla.json",
      text.replace(placed, `${placed},\n          "format": "date-time"`),
    );
    expect(await expectEquivalent(app)).toEqual({ status: "current" });
  });

  it("a filled gap", async () => {
    const app = copyApp("express-orders");
    edit(app, ORDERS, "  note?: string;", "  note?: any;");
    const { host } = await capture(
      [
        "init",
        "--actions",
        "create_order,get_order",
        "--yes",
        "--no-install",
        "--json",
      ],
      "json",
      { commands: [init], cwd: () => app },
    );
    const out = JSON.parse(host.text("stdout")) as {
      warnings: { code: string; at: string }[];
    };
    const gap = out.warnings.find((w) => w.code === "W-SCHEMA-ANY");
    expect(gap?.at).toMatch(/\/note$/u);
    // A person fills it in koopla.json.
    const manifest = manifestOf(app);
    const path = (gap?.at ?? "").slice(1).split("/");
    let parent = manifest as Record<string, unknown>;
    for (const key of path.slice(0, -1))
      parent = parent[key] as Record<string, unknown>;
    parent[path.at(-1) ?? ""] = { type: "string", maxLength: 500 };
    write(app, "koopla.json", `${JSON.stringify(manifest, null, 2)}\n`);
    expect(await expectEquivalent(app)).toEqual({ status: "current" });
  });

  it("a stale entry: init --yes keeps it", async () => {
    const app = await initialised();
    edit(
      app,
      ORDERS,
      'ordersRouter.delete("/:id", (_req, res) => {\n  res.status(204).end();\n});\n',
      "",
    );
    expect(await expectEquivalent(app)).toEqual({ status: "current" });
  });
});

describe("driftOf: skipped, never failed (§11.2)", () => {
  it("no_project: koopla.json with no package.json beside it", async () => {
    const dir = tempDir();
    expect(await driftOf(dir, { koopla: "0.1" })).toEqual({
      status: "skipped",
      reason: "no_project",
    });
  });

  it("not_installed: dependencies listed and no node_modules", async () => {
    const app = await initialised();
    remove(app, "node_modules");
    expect(await driftIn(app)).toEqual({
      status: "skipped",
      reason: "not_installed",
    });
  });

  it("nothing_found: the scan finds no action and no event", async () => {
    const dir = tempDir();
    write(dir, "package.json", '{ "name": "notes", "version": "1.0.0" }\n');
    write(dir, "index.js", "export const notes = [];\n");
    expect(await driftOf(dir, { koopla: "0.1" })).toEqual({
      status: "skipped",
      reason: "nothing_found",
    });
  });

  it("scan_failed: an unreadable package.json, with its message", async () => {
    const dir = tempDir();
    write(dir, "package.json", "{ name: notes\n");
    const drift = await driftOf(dir, { koopla: "0.1" });
    expect(drift).toEqual({
      status: "skipped",
      reason: "scan_failed",
      message: expect.any(String) as unknown,
    });
  });
});
