// koopla init in every state of spec cli-init §11, each in pretty, no-color
// and json (ADR-0006 §9). The Designer reviews the pretty snapshots against
// the init artboard and the spec.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { init } from "../../src/commands/init/index.js";
import { checkDocument } from "../../src/manifest/index.js";
import {
  addSdk,
  cleanApps,
  copyApp,
  edit,
  editPackage,
  read,
  remove,
  runInit,
  tempDir,
  write,
} from "../support/apps.js";
import {
  capture,
  snapshot,
  type Invocation,
  type ModeName,
} from "../support/modes.js";

const DOWN = "\u001b[B";
const REFUND_ROUTE = "app/api/orders/[id]/refund/route.ts";
const STRIPE_ROUTE = "app/api/stripe/route.ts";
const npx = { npm_command: "exec" };
/** Enter on the actions list, then yes to the events. */
const FIRST_RUN_ANSWERS = ["\r", "\r"];

interface State {
  /** Arguments after init, in a terminal. */
  readonly argv?: readonly string[];
  /** Arguments after init with --json, where nothing can be asked. */
  readonly json?: readonly string[];
  readonly answers?: readonly string[];
  readonly app: () => string;
  readonly exec?: Invocation["exec"];
  readonly modes?: readonly ModeName[];
}

/** Snapshots one state of init in its modes, each in a fresh copy. */
async function state(name: string, s: State): Promise<void> {
  const base: Invocation = {
    commands: [init],
    env: npx,
    cwd: s.app,
    ...(s.answers === undefined ? {} : { answers: s.answers }),
    ...(s.exec === undefined ? {} : { exec: s.exec }),
  };
  const modes = s.modes ?? ["pretty", "no-color", "json"];
  const terminal = modes.filter((mode) => mode !== "json");
  if (terminal.length > 0)
    await snapshot(
      `commands/init.${name}`,
      ["init", ...(s.argv ?? [])],
      base,
      terminal,
    );
  if (modes.includes("json"))
    await snapshot(
      `commands/init.${name}`,
      ["init", ...(s.json ?? s.argv ?? [])],
      base,
      ["json"],
    );
}

/**
 * next-shop's first run as on the artboard, named with flags: --yes alone
 * takes no route the SDK doesn't declare (ADR-0014 §5).
 */
const ARTBOARD_CHOICES = [
  "--actions",
  "refund_order,get_order,create_discount",
  "--events",
  "order.paid,refund.created",
];

/** An app after a first run, as a later run finds it. */
async function initialised(
  fixture: string,
  argv: readonly string[] = ARTBOARD_CHOICES,
): Promise<string> {
  const app = copyApp(fixture);
  expect(await runInit(app, ["--yes", "--no-install", ...argv])).toBe(0);
  // As if the SDK had been added.
  addSdk(app);
  return app;
}

/** The actions and events in an app's koopla.json. */
function manifestOf(app: string): {
  actions: Record<string, unknown>;
  events: Record<string, unknown>;
} {
  return JSON.parse(read(app, "koopla.json")) as {
    actions: Record<string, unknown>;
    events: Record<string, unknown>;
  };
}

afterAll(cleanApps);
// Each run builds a TypeScript program over a real app: seconds, not ms.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe("koopla init: first runs", () => {
  it("first-run: the artboard's session on next-shop", async () => {
    await state("first-run", {
      app: () => copyApp("next-shop"),
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--yes"],
    });
  });

  it("first-run-express: an Express app with no events", async () => {
    await state("first-run-express", {
      app: () => copyApp("express-orders"),
      answers: ["\r"],
      json: ["--actions", "create_order,get_order", "--yes"],
    });
  });

  it("first-run-no-install: the add command moves to Next", async () => {
    await state("first-run-no-install", {
      app: () => copyApp("next-shop"),
      argv: ["--no-install"],
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--no-install", "--yes"],
    });
  });

  it("first-run-dry-run: every item as +, nothing written", async () => {
    const app = copyApp("next-shop");
    await state("first-run-dry-run", {
      app: () => app,
      argv: ["--dry-run"],
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--dry-run", "--yes"],
    });
    expect(() => read(app, "koopla.json")).toThrow();
    expect(() => read(app, "AGENTS.md")).toThrow();
  });

  it("first-run-app-id: package.json's name doesn't fit", async () => {
    const template = copyApp("next-shop");
    editPackage(template, (pkg) => {
      pkg["name"] = "@acme/Shop Web!";
    });
    await state("first-run-app-id", {
      app: () => copyApp(template),
      answers: ["\r", ...FIRST_RUN_ANSWERS],
      json: [...ARTBOARD_CHOICES, "--yes"],
    });
  });

  it("needs-answer: no terminal and no --yes", async () => {
    await state("needs-answer", {
      app: () => copyApp("next-shop"),
      modes: ["piped", "json"],
    });
  });

  it("agents-md-markers: AGENTS.md is left alone", async () => {
    const template = copyApp("next-shop");
    write(
      template,
      "AGENTS.md",
      "# Shop\n\nRun pnpm test before you push.\n\n<!-- koopla:begin -->\nAn old block, cut short.\n",
    );
    await state("agents-md-markers", {
      app: () => copyApp(template),
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--yes"],
    });
  });

  it("manifest-mismatch: the code declares one action through the SDK", async () => {
    const template = copyApp("next-shop");
    addSdk(template, { zod: "^4.0.0" });
    write(
      template,
      "lib/koopla.ts",
      [
        'import { koopla } from "@koopla/sdk";',
        'import { z } from "zod";',
        "",
        'export const app = koopla({ name: "shop" });',
        "",
        "/** Refunds an order, in full or in part. */",
        "app.action(",
        '  "refund_order",',
        "  z.object({ id: z.string(), amount: z.number(), reason: z.string() }),",
        "  async (input) => ({ id: input.id, refunded: input.amount }),",
        ");",
        "",
      ].join("\n"),
    );
    await state("manifest-mismatch", {
      app: () => copyApp(template),
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--yes"],
    });
  });

  it("sixty-routes: the actions list scrolls", async () => {
    const template = copyApp("express-orders");
    write(
      template,
      "src/widgets.ts",
      [
        'import { Router } from "express";',
        "",
        "export const widgets = Router();",
        ...Array.from(
          { length: 56 },
          (_, i) =>
            `widgets.post("/widget${String(i + 1).padStart(2, "0")}s", (_req, res) => { res.json({ ok: true }); });`,
        ),
        "",
      ].join("\n"),
    );
    await state("sixty-routes", {
      app: () => copyApp(template),
      answers: [`${DOWN.repeat(14)} \r`],
      json: ["--yes"],
    });
  });
});

describe("koopla init --yes on a first run: only what the SDK declares (ADR-0014 §5)", () => {
  it("first-run-yes-express: adds no route, and lists each one", async () => {
    await state("first-run-yes-express", {
      app: () => copyApp("express-orders"),
      argv: ["--yes"],
    });
    const app = copyApp("express-orders");
    expect(await runInit(app, ["--yes", "--no-install"])).toBe(0);
    const written = manifestOf(app);
    expect(Object.keys(written.actions)).toEqual([]);
    expect(Object.keys(written.events)).toEqual([]);
  });

  it("first-run-none-chosen-express: the empty note, interactively (spec cli-init §1.2)", async () => {
    await state("first-run-none-chosen-express", {
      app: () => copyApp("express-orders"),
      // Unchoose create_order and get_order, the two suggested.
      answers: [`${DOWN} ${DOWN} \r`],
      json: ["--actions", "", "--yes"],
    });
  });

  it("prints no note when the SDK's code was left unchosen: W-MANIFEST-MISMATCH says it", async () => {
    const { exit, host } = await capture(
      ["init", "--actions", "", "--events", "", "--yes"],
      "no-color",
      { commands: [init], env: npx, cwd: () => copyApp("express-billing") },
    );
    expect(exit).toBe(0);
    const stdout = host.text("stdout");
    expect(stdout).toContain("koopla.json leaves out");
    expect(stdout).not.toContain("Other apps can't use this app yet");
    expect(stdout).not.toContain("Your code doesn't serve these yet");
  });

  it("first-run-yes-sdk: adds what the SDK declares, and lists the route", async () => {
    await state("first-run-yes-sdk", {
      app: () => copyApp("express-billing"),
      argv: ["--yes"],
    });
    const app = copyApp("express-billing");
    expect(await runInit(app, ["--yes", "--no-install"])).toBe(0);
    const written = manifestOf(app);
    expect(Object.keys(written.actions)).toEqual(["create_invoice"]);
    expect(Object.keys(written.events)).toEqual(["invoice.paid"]);
  });

  it("lists the route it leaves out, as the question shows it", async () => {
    const { exit, host } = await capture(["init", "--yes"], "no-color", {
      commands: [init],
      env: npx,
      cwd: () => copyApp("express-billing"),
    });
    expect(exit).toBe(0);
    expect(host.text("stderr")).toMatch(/\[ \] create_pay +POST +\/pay/u);
    expect(host.text("stderr")).toMatch(/\[x\] create_invoice +app\.action/u);
  });

  it("an interactive first run still chooses the route by default", async () => {
    const app = copyApp("express-billing");
    const { exit } = await capture(["init", "--no-install"], "no-color", {
      commands: [init],
      env: npx,
      cwd: () => app,
      answers: FIRST_RUN_ANSWERS,
    });
    expect(exit).toBe(0);
    expect(Object.keys(manifestOf(app).actions)).toEqual([
      "create_invoice",
      "create_pay",
    ]);
  });
});

describe("koopla init: nothing found, or SDK calls it can't read (spec cli-init §1.1)", () => {
  /** An Express app in JavaScript with no routes yet, as npm makes it. */
  function emptyExpressApp(): string {
    const app = tempDir();
    write(
      app,
      "package.json",
      `${JSON.stringify(
        {
          name: "orders-api",
          version: "0.1.0",
          type: "module",
          scripts: { dev: "node --watch src/server.js" },
          dependencies: { express: "^5.3.0" },
        },
        null,
        2,
      )}\n`,
    );
    write(
      app,
      "src/server.js",
      [
        'import express from "express";',
        'import { db } from "./db.js";',
        "",
        "const server = express();",
        "server.use(express.json());",
        "server.listen(4000, () => db.connect());",
        "",
      ].join("\n"),
    );
    write(app, "src/db.js", "export const db = { connect() {} };\n");
    return app;
  }

  /** lib/koopla.ts declares an action and an event before the SDK is added. */
  function declared(app: string): string {
    write(
      app,
      "lib/koopla.ts",
      [
        'import { koopla } from "@koopla/sdk";',
        'import { z } from "zod";',
        "",
        'export const app = koopla({ name: "shop" });',
        "",
        'app.action("refund", z.object({ id: z.string() }), async (input) => ({ id: input.id }));',
        'export const paid = app.event("order.paid", z.object({ id: z.string() }));',
        "",
      ].join("\n"),
    );
    return app;
  }

  it("first-run-express-js: routes found with no @types/express", async () => {
    await state("first-run-express-js", {
      app: () => copyApp("express-orders-js", { without: ["@types/express"] }),
      answers: ["\r"],
      json: ["--actions", "create_order,get_order", "--yes"],
    });
  });

  it("nothing-found: no-matches, and no Built line or Next block", async () => {
    const template = emptyExpressApp();
    await state("nothing-found", {
      app: () => copyApp(template),
      json: ["--yes"],
    });
  });

  it("nothing-found-not-installed: a fresh clone", async () => {
    const template = emptyExpressApp();
    await state("nothing-found-not-installed", {
      app: () => copyApp(template, "none"),
      json: ["--yes"],
    });
  });

  it("sdk-unresolved: the SDK added this run, then init again", async () => {
    const template = declared(
      copyApp("next-shop", { without: ["@koopla/sdk"] }),
    );
    await state("sdk-unresolved", {
      app: () => copyApp(template, { without: ["@koopla/sdk"] }),
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--yes"],
    });
  });

  it("sdk-unresolved-no-install: add the SDK, then init again", async () => {
    const template = declared(
      copyApp("next-shop", { without: ["@koopla/sdk"] }),
    );
    await state("sdk-unresolved-no-install", {
      app: () => copyApp(template, { without: ["@koopla/sdk"] }),
      argv: ["--no-install"],
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--no-install", "--yes"],
    });
  });

  it("only SDK calls it can't read: Found stays ✓, and W-SDK-UNRESOLVED says why", async () => {
    const app = declared(
      copyApp(emptyExpressApp(), { without: ["@koopla/sdk"] }),
    );
    const { exit, host } = await capture(["init", "--yes"], "json", {
      commands: [init],
      cwd: () => app,
    });
    expect(exit).toBe(0);
    const result = JSON.parse(host.text("stdout")) as {
      warnings: { code: string }[];
      next: string[];
    };
    expect(result.warnings.map((w) => w.code)).toEqual(["W-SDK-UNRESOLVED"]);
    expect(result.next).toEqual([
      "koopla init",
      "docker run -p 127.0.0.1:7400:7400 koopla/hub",
      "koopla pair",
      "koopla dev",
    ]);
  });

  it("a later run with the SDK in package.json, not installed: install, then init again", async () => {
    const template = declared(
      copyApp("next-shop", { without: ["@koopla/sdk"] }),
    );
    addSdk(template, { zod: "^4.0.0" });
    const app = copyApp(template, { without: ["@koopla/sdk"] });
    write(
      app,
      "koopla.json",
      read(await initialisedWithRefund(), "koopla.json"),
    );
    const shown = await capture(["init", "--yes"], "no-color", {
      commands: [init],
      cwd: () => app,
      env: npx,
    });
    expect(shown.exit).toBe(0);
    const text = shown.host.text("stdout");
    expect(text).toContain(
      "warn  2 declared with the SDK, and init can't read them yet  refund, order.paid",
    );
    expect(text).toMatch(
      /1 +Install packages +pnpm install\n.*2 +Run init again +npx koopla init/u,
    );
    // The entry the unread call declares isn't stale, so nothing warns.
    expect(text).not.toContain("init can't find its code");
    expect(manifestOf(app).actions).toHaveProperty("refund");
  });

  it("a dry run puts the SDK's add command before init again", async () => {
    const template = declared(
      copyApp("next-shop", { without: ["@koopla/sdk"] }),
    );
    const { host } = await capture(["init", "--dry-run", "--yes"], "json", {
      commands: [init],
      cwd: () => copyApp(template, { without: ["@koopla/sdk"] }),
    });
    expect(
      (JSON.parse(host.text("stdout")) as { next: string[] }).next,
    ).toEqual(["pnpm add @koopla/sdk", "koopla init"]);
  });
});

/** next-shop after a first run, with an action named refund in koopla.json. */
async function initialisedWithRefund(): Promise<string> {
  const app = await initialised("next-shop");
  const manifest = JSON.parse(read(app, "koopla.json")) as {
    actions: Record<string, unknown>;
  };
  manifest.actions["refund"] = manifest.actions["refund_order"];
  write(app, "koopla.json", `${JSON.stringify(manifest, null, 2)}\n`);
  return app;
}

describe("koopla init: later runs", () => {
  let all: string;
  let changed: string;

  beforeAll(async () => {
    all = await initialised("next-shop", [
      "--actions",
      "refund_order,get_order,list_products,create_discount",
      "--events",
      "order.paid,refund.created",
    ]);
    changed = await initialised("next-shop");
    // A person fills the gap and refines a type in koopla.json…
    const manifest = JSON.parse(read(changed, "koopla.json")) as {
      actions: {
        refund_order: { input: { properties: Record<string, unknown> } };
      };
      schemas: { Refund: { properties: { id: Record<string, unknown> } } };
    };
    manifest.actions.refund_order.input.properties["reason"] = {
      type: "string",
      maxLength: 500,
      description: "Free text from the support form.",
    };
    manifest.schemas.Refund.properties.id["format"] = "uuid";
    write(changed, "koopla.json", `${JSON.stringify(manifest, null, 2)}\n`);
    // …then the code changes: a new input field, a type, and a new route.
    edit(
      changed,
      "app/api/orders/[id]/refund/route.ts",
      "  reason: any;\n",
      "  reason: any;\n  /** For the customer's receipt. */\n  note: string;\n",
    );
    edit(changed, "lib/types.ts", "  total: number;", "  total: string;");
    write(
      changed,
      "app/api/orders/[id]/cancel/route.ts",
      [
        'import { NextResponse } from "next/server";',
        "",
        "export async function POST(",
        "  _request: Request,",
        "  { params }: { params: Promise<{ id: string }> },",
        ") {",
        "  const { id } = await params;",
        "  return NextResponse.json({ id, cancelled: true });",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("later-nothing: nothing to change, nothing asked", async () => {
    await state("later-nothing", { app: () => copyApp(all) });
  });

  it("later-plan: the plan, then yes", async () => {
    const app = copyApp(changed);
    await state("later-plan", {
      app: () => copyApp(changed),
      // create_discount is last on the list: unchoose it.
      answers: [`${DOWN.repeat(4)} \r`, "\r"],
      json: ["--actions", "refund_order,get_order", "--yes"],
    });
    // What a person set in koopla.json survives the merge.
    expect(await runInit(app, ["--yes"])).toBe(0);
    const merged = JSON.parse(read(app, "koopla.json")) as Record<
      string,
      never
    >;
    expect(merged).toMatchObject({
      actions: {
        refund_order: {
          input: {
            properties: {
              reason: { type: "string", maxLength: 500 },
              note: { type: "string" },
            },
          },
        },
      },
      schemas: {
        Refund: { properties: { id: { type: "string", format: "uuid" } } },
        Order: { properties: { total: { type: "string" } } },
      },
    });
  });

  it("later-plan-declined: no writes nothing and exits 0", async () => {
    const app = copyApp(changed);
    const before = read(app, "koopla.json");
    await state("later-plan-declined", {
      app: () => app,
      answers: ["\r", "n\r"],
      modes: ["pretty", "no-color"],
    });
    expect(read(app, "koopla.json")).toBe(before);
  });

  it("later-dry-run: the plan, and nothing written", async () => {
    const app = copyApp(changed);
    const before = read(app, "koopla.json");
    await state("later-dry-run", {
      app: () => app,
      argv: ["--dry-run"],
      answers: ["\r"],
      json: ["--dry-run", "--yes"],
    });
    expect(read(app, "koopla.json")).toBe(before);
  });

  it("later-yes-no-tty: --yes keeps every entry and adds no route", async () => {
    await state("later-yes-no-tty", {
      app: () => copyApp(changed),
      argv: ["--yes"],
      modes: ["piped", "json"],
    });
  });

  it("is a fixed point: a second run with --yes changes nothing", async () => {
    const app = copyApp(changed);
    expect(await runInit(app, ["--yes"])).toBe(0);
    const once = read(app, "koopla.json");
    const { exit, host } = await capture(["init", "--yes"], "json", {
      commands: [init],
      cwd: () => app,
    });
    expect(exit).toBe(0);
    expect(read(app, "koopla.json")).toBe(once);
    expect(JSON.parse(host.text("stdout"))).toMatchObject({
      files: { "koopla.json": "unchanged", "AGENTS.md": "unchanged" },
      changes: [],
    });
  });
});

describe("koopla init: entries whose code is gone (spec cli-init §2.1)", () => {
  let gone: string;

  beforeAll(async () => {
    // The first run of §1, then the refund route is deleted.
    gone = await initialised("next-shop");
    remove(gone, REFUND_ROUTE);
  });

  it("stale-entry: offered unchosen, and the plan removes it", async () => {
    const apps: string[] = [];
    await state("stale-entry", {
      app: () => {
        const app = copyApp(gone);
        apps.push(app);
        return app;
      },
      answers: ["\r", "\r"],
      json: ["--actions", "get_order,create_discount", "--yes"],
    });
    for (const app of apps)
      expect(Object.keys(manifestOf(app).actions)).toEqual([
        "get_order",
        "create_discount",
      ]);
  });

  it("stale-entry-yes: --yes keeps it and warns", async () => {
    const app = copyApp(gone);
    const before = read(app, "koopla.json");
    await state("stale-entry-yes", {
      app: () => app,
      argv: ["--yes"],
    });
    expect(read(app, "koopla.json")).toBe(before);
  });

  it("--actions naming a stale entry keeps it, and warns", async () => {
    const app = copyApp(gone);
    const { exit, host } = await capture(
      ["init", "--actions", "get_order,create_discount,refund_order", "--yes"],
      "json",
      { commands: [init], cwd: () => app },
    );
    expect(exit).toBe(0);
    const out = JSON.parse(host.text("stdout")) as {
      warnings: { code: string }[];
    };
    expect(out.warnings).toEqual([
      {
        code: "W-MANIFEST-STALE",
        at: "/actions/refund_order",
        message:
          "koopla.json keeps refund_order, and init can't find its code. Remove it with koopla init, or restore its code.",
        kind: "action",
        name: "refund_order",
      },
    ]);
    expect(Object.keys(manifestOf(app).actions)).toContain("refund_order");
  });

  it("a dry run warns about what its plan keeps, before the version", async () => {
    const app = copyApp(gone);
    const before = read(app, "koopla.json");
    const { exit, host } = await capture(
      ["init", "--dry-run", "--actions", "get_order,refund_order"],
      "no-color",
      { commands: [init], cwd: () => app, env: npx },
    );
    expect(exit).toBe(0);
    const out = host.text("stdout");
    const order = [
      "del   create_discount",
      "warn  koopla.json keeps refund_order, and init can't find its code",
      "      Remove it with npx koopla init, or restore its code.",
      "warn  koopla.json changes, and version is still 0.1.0",
      "Dry run, nothing written",
    ].map((line) => out.indexOf(line));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(read(app, "koopla.json")).toBe(before);
  });

  it("a stale event too: one line each, and one fix line", async () => {
    const template = copyApp(gone);
    remove(template, STRIPE_ROUTE);
    const { exit, host } = await capture(["init", "--yes"], "no-color", {
      commands: [init],
      cwd: () => copyApp(template),
      env: npx,
    });
    expect(exit).toBe(0);
    expect(host.text("stdout")).toContain(
      [
        "warn  koopla.json keeps refund_order, and init can't find its code",
        "warn  koopla.json keeps order.paid, and init can't find its code",
        "      Remove them with npx koopla init, or restore their code.",
      ].join("\n"),
    );
    // Interactive, the stale event is offered unchosen, last.
    const asked = await capture(["init", "--dry-run"], "no-color", {
      commands: [init],
      cwd: () => copyApp(template),
      env: npx,
      answers: ["\r", "\r"],
    });
    expect(asked.exit).toBe(0);
    expect(asked.host.text("stdout")).toMatch(
      /del +order\.paid +event, no code found/u,
    );
  });

  it("a scan that finds nothing calls nothing stale", async () => {
    // init can't read this app's code: Enter must not empty koopla.json.
    const template = copyApp(gone);
    remove(template, "app");
    remove(template, "lib");
    const app = copyApp(template);
    const before = read(app, "koopla.json");
    const { exit, host } = await capture(["init"], "json", {
      commands: [init],
      cwd: () => app,
    });
    expect(exit).toBe(0);
    expect(JSON.parse(host.text("stdout"))).toMatchObject({
      files: { "koopla.json": "unchanged" },
      changes: [],
      warnings: [],
    });
    expect(read(app, "koopla.json")).toBe(before);
    const shown = await capture(["init"], "no-color", {
      commands: [init],
      cwd: () => app,
      env: npx,
    });
    expect(shown.host.text("stdout")).toContain(
      "Found no routes or server actions, and 3 only in koopla.json",
    );
  });
});

describe("koopla init: Found counts the choices (spec cli-init §1)", () => {
  const dir = fileURLToPath(
    new URL("../__snapshots__/commands/", import.meta.url),
  );
  const question = "Which of these should other apps be able to call?";
  /** The snapshots that answer the actions question, and its choices. */
  const asked = readdirSync(dir)
    .filter((name) => /^init\..*\.(?:no-color|piped)\.txt$/u.test(name))
    .map((name) => {
      const text = readFileSync(`${dir}${name}`, "utf8");
      const at = text.indexOf(question);
      const choices =
        at < 0 ? undefined : / \d+ of (\d+) selected/u.exec(text.slice(at));
      return [name, text, choices?.[1]] as const;
    })
    .filter(([, , choices]) => choices !== undefined);

  it("reads the snapshots that ask the actions question", () => {
    expect(asked.length).toBeGreaterThan(10);
  });

  it.each(asked)("%s", (_, text, choices) => {
    const found = / Found (.*?) {2}in /u.exec(text)?.[1] ?? "";
    // The SDK part counts its events too, which the question doesn't offer.
    const total = [...found.matchAll(/(\d+) (\w+)/gu)]
      .filter(([, , word]) => word !== "event" && word !== "events")
      .reduce((sum, [, n]) => sum + Number(n), 0);
    expect(String(total)).toBe(choices);
  });
});

describe("koopla init: what it writes", () => {
  it("writes a koopla.json that passes the spec's checker", async () => {
    const choices: Record<string, readonly string[]> = {
      "next-shop": ARTBOARD_CHOICES,
      "express-orders": ["--actions", "create_order,get_order"],
    };
    for (const [fixture, argv] of Object.entries(choices)) {
      const app = copyApp(fixture);
      expect(await runInit(app, [...argv, "--yes", "--no-install"])).toBe(0);
      const text = read(app, "koopla.json");
      expect(checkDocument(JSON.parse(text))).toEqual([]);
      await expect(text).toMatchFileSnapshot(
        `../__snapshots__/manifest/${fixture}.koopla.json`,
      );
    }
  });

  it("writes the AGENTS.md block of spec cli-init §10", async () => {
    const app = copyApp("next-shop");
    expect(await runInit(app, ["--yes", "--no-install"])).toBe(0);
    await expect(read(app, "AGENTS.md")).toMatchFileSnapshot(
      "../__snapshots__/manifest/next-shop.AGENTS.md",
    );
  });

  it("adds the SDK with the app's package manager, in its root", async () => {
    const app = copyApp("next-shop");
    const { exit, host } = await capture(["init", "--yes"], "json", {
      commands: [init],
      cwd: () => app,
    });
    expect(exit).toBe(0);
    expect(host.execs).toEqual([
      { command: "pnpm", args: ["add", "@koopla/sdk"], cwd: app },
    ]);
  });
});

describe("koopla init: errors", () => {
  it("E-NO-PACKAGE-JSON, with the app's root above", async () => {
    await state("no-package-json", {
      app: () => {
        const dir = tempDir();
        write(dir, "package.json", '{ "name": "shop" }\n');
        write(dir, "src/app/.keep", "");
        return `${dir}/src/app`;
      },
    });
  });

  it("E-FRAMEWORK-UNSUPPORTED", async () => {
    await state("framework-unsupported", {
      app: () => {
        const dir = tempDir();
        write(
          dir,
          "package.json",
          '{ "name": "shop", "dependencies": { "fastify": "^5.0.0" } }\n',
        );
        return dir;
      },
    });
  });

  // Each problem has the checker's plain message: a pattern's for version and
  // a length limit's for group (BORG-455).
  it("E-MANIFEST-INVALID, with the checker's problems", async () => {
    const template = copyApp("next-shop");
    write(
      template,
      "koopla.json",
      `${JSON.stringify(
        {
          koopla: "0.1",
          app: "shop",
          version: "1.0",
          group: "Billing, invoicing and payments for the EU shop",
          transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
          actions: {
            refund: { input: { $ref: "#/schemas/Refund" }, output: {} },
          },
        },
        null,
        2,
      )}\n`,
    );
    await state("manifest-invalid", { app: () => copyApp(template) });
  });

  // An empty group is one problem, its length limit's: the pattern adds
  // nothing to "must be at least 1 character" (BORG-456).
  it("E-MANIFEST-INVALID, with an empty group", async () => {
    const template = copyApp("next-shop");
    write(
      template,
      "koopla.json",
      `${JSON.stringify(
        {
          koopla: "0.1",
          app: "shop",
          version: "1.0.0",
          group: "",
          transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
        },
        null,
        2,
      )}\n`,
    );
    await state("manifest-invalid-empty-group", {
      app: () => copyApp(template),
    });
  });

  it("E-MANIFEST-INVALID when koopla.json isn't JSON", async () => {
    const template = copyApp("next-shop");
    write(
      template,
      "koopla.json",
      '{\n  "koopla": "0.1",\n  "app" "shop"\n}\n',
    );
    await state("manifest-not-json", { app: () => copyApp(template) });
  });

  it("E-MANIFEST-YAML", async () => {
    const template = copyApp("next-shop");
    write(template, "koopla.yaml", "koopla: '0.1'\napp: shop\n");
    await state("manifest-yaml", { app: () => copyApp(template) });
  });

  it("E-INSTALL-FAILED, after the files are written", async () => {
    await state("install-failed", {
      app: () => copyApp("next-shop"),
      answers: FIRST_RUN_ANSWERS,
      json: [...ARTBOARD_CHOICES, "--yes"],
      exec: () => ({
        exitCode: 1,
        output: [
          "Progress: resolved 1, reused 0, downloaded 0, added 0",
          "",
          " ERR_PNPM_FETCH_404  GET https://registry.npmjs.org/@koopla%2Fsdk: Not Found - 404",
          "",
          "This error happened while installing a direct dependency of /work/shop",
          "",
          "@koopla/sdk is not in the npm registry, or you have no permission to fetch it.",
          "No authorization header was set for the request.",
          "",
        ].join("\n"),
      }),
    });
  });
});
