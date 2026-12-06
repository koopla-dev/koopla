// koopla init in every state of spec cli-init §11, each in pretty, no-color
// and json (ADR-0006 §9). The Designer reviews the pretty snapshots against
// the init artboard and the spec.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { init } from "../../src/commands/init/index.js";
import { checkDocument } from "../../src/manifest/index.js";
import {
  cleanApps,
  copyApp,
  edit,
  editPackage,
  read,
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

/** An app after a first run with --yes, as a later run finds it. */
async function initialised(
  fixture: string,
  argv: readonly string[] = [],
): Promise<string> {
  const app = copyApp(fixture);
  expect(await runInit(app, ["--yes", "--no-install", ...argv])).toBe(0);
  // As if the SDK had been added.
  editPackage(app, (pkg) => {
    pkg["dependencies"] = {
      ...(pkg["dependencies"] as object),
      "@koopla/sdk": "^0.1.0",
    };
  });
  return app;
}

afterAll(cleanApps);
// Each run builds a TypeScript program over a real app: seconds, not ms.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe("koopla init: first runs", () => {
  it("first-run: the artboard's session on next-shop", async () => {
    await state("first-run", {
      app: () => copyApp("next-shop"),
      answers: FIRST_RUN_ANSWERS,
      json: ["--yes"],
    });
  });

  it("first-run-express: an Express app with no events", async () => {
    await state("first-run-express", {
      app: () => copyApp("express-orders"),
      answers: ["\r"],
      json: ["--yes"],
    });
  });

  it("first-run-no-install: the add command moves to Next", async () => {
    await state("first-run-no-install", {
      app: () => copyApp("next-shop"),
      argv: ["--no-install"],
      answers: FIRST_RUN_ANSWERS,
      json: ["--no-install", "--yes"],
    });
  });

  it("first-run-dry-run: every item as +, nothing written", async () => {
    const app = copyApp("next-shop");
    await state("first-run-dry-run", {
      app: () => app,
      argv: ["--dry-run"],
      answers: FIRST_RUN_ANSWERS,
      json: ["--dry-run", "--yes"],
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
      json: ["--yes"],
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
      json: ["--yes"],
    });
  });

  it("manifest-mismatch: the code declares one action through the SDK", async () => {
    const template = copyApp("next-shop");
    editPackage(template, (pkg) => {
      pkg["dependencies"] = {
        ...(pkg["dependencies"] as object),
        "@koopla/sdk": "^0.1.0",
        zod: "^4.0.0",
      };
    });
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
      json: ["--yes"],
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

describe("koopla init: later runs", () => {
  let all: string;
  let changed: string;

  beforeAll(async () => {
    all = await initialised("next-shop", [
      "--actions",
      "refund_order,get_order,list_products,create_discount",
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

describe("koopla init: what it writes", () => {
  it("writes a koopla.json that passes the spec's checker", async () => {
    for (const fixture of ["next-shop", "express-orders"]) {
      const app = copyApp(fixture);
      expect(await runInit(app, ["--yes", "--no-install"])).toBe(0);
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
      json: ["--yes"],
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
