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
import {
  addSdk,
  cleanApps,
  copyApp,
  edit,
  remove,
  write,
} from "../support/apps.js";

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
  addSdk(app, { zod: "^4.0.0" });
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

  it("express-orders-js: the same routes with no @types/express (spec cli-init §1.1)", async () => {
    const found = await find(
      copyApp("express-orders-js", { without: ["@types/express"] }),
    );
    expect(summary(found).actions).toEqual([
      ["list_orders", "GET /api/orders", "src/orders.js:6", false],
      ["create_order", "POST /api/orders", "src/orders.js:11", true],
      ["get_order", "GET /api/orders/:id", "src/orders.js:22", true],
      ["delete_order", "DELETE /api/orders/:id", "src/orders.js:32", false],
      ["list_health", "GET /health", "src/server.js:8", false],
    ]);
    expect(found.actions[1]?.description).toBe("Places an order.");
  });

  it("untyped Express: require(), express.Router() and a default export", async () => {
    const app = copyApp("express-orders-js", "none");
    write(
      app,
      "package.json",
      '{ "name": "orders-api", "dependencies": { "express": "^5.3.0" } }\n',
    );
    remove(app, "src");
    write(
      app,
      "src/server.js",
      [
        'const express = require("express");',
        'const { Router } = require("express");',
        'const invoices = require("./invoices.cjs");',
        "",
        "const app = express();",
        "const refunds = Router();",
        'refunds.post("/", (req, res) => res.json({ ok: true }));',
        'app.use("/refunds", refunds);',
        'app.use("/invoices", invoices);',
        "// Not an Express app: never a route.",
        "const cache = new Map();",
        'cache.get("/nope");',
        "",
      ].join("\n"),
    );
    write(
      app,
      "src/invoices.cjs",
      [
        'const express = require("express");',
        "",
        "const router = express.Router();",
        'router.get("/:id", (req, res) => res.json({ id: req.params.id }));',
        "module.exports = router;",
        "",
      ].join("\n"),
    );
    expect(
      summary(await find(app)).actions.map(([name, label]) => [name, label]),
    ).toEqual([
      ["get_invoice", "GET /invoices/:id"],
      ["create_refund", "POST /refunds"],
    ]);
  });

  it("an imported `export default router` keeps its use() prefix", async () => {
    const app = copyApp("express-orders-js", { without: ["@types/express"] });
    edit(
      app,
      "src/orders.js",
      "export const ordersRouter = Router();",
      "const ordersRouter = Router();\nexport default ordersRouter;",
    );
    edit(
      app,
      "src/server.js",
      'import { ordersRouter } from "./orders.js";',
      'import ordersRouter from "./orders.js";',
    );
    expect(summary(await find(app)).actions.map(([, label]) => label)).toEqual([
      "GET /api/orders",
      "POST /api/orders",
      "GET /api/orders/:id",
      "DELETE /api/orders/:id",
      "GET /health",
    ]);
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

  it("names the SDK calls it can't read while the SDK isn't installed (spec cli-init §1.1)", async () => {
    const app = copyApp("next-shop", { without: ["@koopla/sdk"] });
    write(
      app,
      "lib/koopla.ts",
      [
        'import { koopla } from "@koopla/sdk";',
        "",
        'export const app = koopla({ name: "shop" });',
        'app.action("refund", schema, async () => ({}));',
        'export const paid = app.event("order.paid", schema);',
        "",
      ].join("\n"),
    );
    write(
      app,
      "lib/more.ts",
      [
        'import * as sdk from "@koopla/sdk";',
        'import { app } from "./koopla";',
        'import { koopla } from "./not-the-sdk";',
        "",
        "const other = sdk.koopla({ name: 'other' });",
        "other.action(`ship`, schema, handler);",
        "app.action(name, schema, handler);",
        'koopla().action("never", schema, handler);',
        "",
      ].join("\n"),
    );
    const found = await find(app);
    expect(found.unread).toEqual([
      { kind: "action", name: "refund", file: "lib/koopla.ts" },
      { kind: "event", name: "order.paid", file: "lib/koopla.ts" },
      { kind: "action", name: "ship", file: "lib/more.ts" },
      { kind: "action", name: undefined, file: "lib/more.ts" },
    ]);
    expect(found.actions.map((a) => a.origin.kind)).not.toContain("sdk");
  });

  it("reads SDK calls through the SDK once it is a dependency, installed", async () => {
    const app = withSdk();
    write(
      app,
      "lib/koopla.ts",
      'import { koopla } from "@koopla/sdk";\nimport { z } from "zod";\n\nexport const app = koopla({ name: "shop" });\napp.action("refund", z.object({}), async () => ({}));\n',
    );
    const found = await find(app);
    expect(found.unread).toEqual([]);
    expect(found.actions[0]).toMatchObject({
      name: "refund",
      origin: { kind: "sdk" },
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
