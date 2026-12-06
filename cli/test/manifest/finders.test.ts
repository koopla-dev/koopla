// The finders (ADR-0014 §2) on the fixture apps, with real types from next,
// express, drizzle-orm and @koopla/sdk: names, origins, duplicates, and the
// SDK's own endpoint left out.
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createScan,
  findCandidates,
  loadTypeScript,
  readProject,
  type Found,
} from "../../src/manifest/index.js";
import { cleanApps, copyApp, editPackage, write } from "../support/apps.js";

afterAll(cleanApps);
// Each run builds a TypeScript program over a real app: seconds, not ms.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

async function find(app: string): Promise<Found> {
  const read = await readProject(app);
  if (read.kind !== "found") throw new Error("no package.json");
  return findCandidates(createScan(await loadTypeScript(), read.project));
}

const summary = (found: Found) => ({
  actions: found.actions.map((a) => [
    a.name,
    a.origin.label,
    `${a.origin.file}:${String(a.origin.line)}`,
    a.suggested,
  ]),
  events: found.events.map((e) => [
    e.name,
    `${e.origin.file}:${String(e.origin.line)}`,
  ]),
});

/** next-shop with @koopla/sdk and zod as dependencies. */
function withSdk(): string {
  const app = copyApp("next-shop");
  editPackage(app, (pkg) => {
    pkg["dependencies"] = {
      ...(pkg["dependencies"] as object),
      "@koopla/sdk": "^0.1.0",
      zod: "^4.0.0",
    };
  });
  return app;
}

describe("finders", () => {
  it("next-shop: routes, a server action and database writes", async () => {
    expect(summary(await find(copyApp("next-shop")))).toEqual({
      actions: [
        [
          "refund_order",
          "POST /api/orders/[id]/refund",
          "app/api/orders/[id]/refund/route.ts:13",
          true,
        ],
        [
          "get_order",
          "GET /api/orders/[id]",
          "app/api/orders/[id]/route.ts:5",
          true,
        ],
        [
          "list_products",
          "GET /api/products",
          "app/api/products/route.ts:5",
          false,
        ],
        ["create_discount", "server action", "lib/discounts.ts:18", true],
      ],
      events: [
        ["order.paid", "app/api/stripe/route.ts:18"],
        ["refund.created", "lib/refunds.ts:42"],
      ],
    });
  });

  it("express-orders: the prefix from use(), and doc comments", async () => {
    const found = await find(copyApp("express-orders"));
    expect(summary(found).actions).toEqual([
      ["list_orders", "GET /api/orders", "src/orders.ts:20", false],
      ["create_order", "POST /api/orders", "src/orders.ts:25", true],
      ["get_order", "GET /api/orders/:id", "src/orders.ts:36", true],
      ["delete_order", "DELETE /api/orders/:id", "src/orders.ts:46", false],
      ["list_health", "GET /health", "src/server.ts:8", false],
    ]);
    expect(found.actions.find((a) => a.name === "get_order")).toMatchObject({
      idempotent: true,
    });
  });

  it("an app.action replaces the route of the same name", async () => {
    const app = withSdk();
    write(
      app,
      "lib/koopla.ts",
      [
        'import { koopla } from "@koopla/sdk";',
        'import { z } from "zod";',
        "",
        'export const app = koopla({ name: "shop" });',
        "",
        "/** Refunds an order. */",
        'app.action("refund_order", z.object({ id: z.string() }), async (input) => ({ id: input.id }));',
        'export const shipped = app.event("order.shipped", z.object({ id: z.string() }));',
        "",
      ].join("\n"),
    );
    const found = await find(app);
    expect(found.actions[0]).toMatchObject({
      name: "refund_order",
      origin: {
        kind: "sdk",
        label: "app.action",
        file: "lib/koopla.ts",
        line: 7,
      },
      description: "Refunds an order.",
      suggested: true,
    });
    expect(found.actions.filter((a) => a.name === "refund_order")).toHaveLength(
      1,
    );
    expect(found.events[0]).toMatchObject({
      name: "order.shipped",
      origin: {
        kind: "sdk",
        label: "app.event",
        file: "lib/koopla.ts",
        line: 8,
      },
    });
  });

  it("leaves out the SDK's own endpoint and webhooks", async () => {
    const app = withSdk();
    write(
      app,
      "lib/koopla.ts",
      'import { koopla } from "@koopla/sdk";\n\nexport const app = koopla({ name: "shop" });\n',
    );
    write(
      app,
      "app/api/koopla/route.ts",
      'import { app } from "../../../lib/koopla";\n\nexport const POST = app.fetch;\n',
    );
    write(
      app,
      "app/api/webhooks/github/route.ts",
      "export async function POST(request: Request) {\n  const body = (await request.json()) as { action: string };\n  return Response.json({ ok: body.action });\n}\n",
    );
    const names = (await find(app)).actions.map((a) => a.name);
    expect(names).not.toContain("post_koopla");
    expect(names).not.toContain("post_webhooks_github");
    expect(names).toHaveLength(4);
  });

  it("numbers routes that share a name, and makes one event per table write", async () => {
    const app = copyApp("next-shop");
    write(
      app,
      "app/api/shop/orders/route.ts",
      "export async function POST() {\n  return Response.json({ ok: true });\n}\n",
    );
    write(
      app,
      "lib/refund-again.ts",
      'import { db, refunds } from "./db";\n\nexport async function again() {\n  await db.insert(refunds).values({ id: "x", orderId: "y", amount: 1, reason: "z" });\n}\n',
    );
    const found = await find(app);
    expect(found.actions.map((a) => a.name)).toContain("create_order");
    write(
      app,
      "app/api/orders/route.ts",
      "export async function POST() {\n  return Response.json({ ok: true });\n}\n",
    );
    const again = await find(app);
    expect(
      again.actions
        .map((a) => [a.name, a.origin.label])
        .filter(([n]) => n?.startsWith("create_order")),
    ).toEqual([
      ["create_order", "POST /api/orders"],
      ["create_order_2", "POST /api/shop/orders"],
    ]);
    expect(again.events.filter((e) => e.name === "refund.created")).toEqual([
      expect.objectContaining({
        origin: expect.objectContaining({
          file: "lib/refund-again.ts",
        }) as unknown,
      }),
    ]);
  });
});
