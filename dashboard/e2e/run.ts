// The dashboard against a real hub in Chrome: the screenshots, the full-page
// axe run and the keyboard walkthrough the Designer's spec asks for
// (ADR-0008 §10). Each theme starts in a fresh browser and signs in through
// the sign-in panel with the token the hub printed (BORG-445). It needs Chrome, so like design/render.js it does not run
// in CI.
//
//   pnpm --filter @koopla/dashboard e2e         builds the hub first
//   SKIP_BUILD=1 pnpm --filter @koopla/dashboard e2e
//   ONLY=events pnpm --filter @koopla/dashboard e2e
//   ONLY=audit pnpm --filter @koopla/dashboard e2e
//   ONLY=contracts pnpm --filter @koopla/dashboard e2e
//   ONLY=rules pnpm --filter @koopla/dashboard e2e
//   ONLY=credentials pnpm --filter @koopla/dashboard e2e
//
// Events, the Overview event panels, the smoothness check and the Audit page
// run on a fake hub (e2e/fake-hub.ts) that serves the dashboard's build;
// ONLY=events and ONLY=audit run just those, with no hub binary.
// ONLY=contracts runs the Contracts page on its own hub, seeded through the
// API from e2e/contracts-fixtures.ts. ONLY=rules runs the Rules page on the
// real hub, whose preview and drafts it tests, and on a seeded board.
// ONLY=credentials runs an MCP server's bearer token and OAuth sign-in on
// Settings on the fake hub, with the PUT, DELETE and consent routes answered
// by page.route, and the public /oauth/result page.
//
// Everything it writes goes to dashboard/e2e-output/, which git ignores.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from "playwright-core";
import { isDeepStrictEqual } from "node:util";
import type {
  App,
  Consent,
  DeliveryDetail,
  DeliverySummary,
  McpSync,
  Problem,
  RuleSet,
  ServerCredential,
  Token,
} from "@koopla/spec/types";
import { parse as parseYaml } from "yaml";
import { FakeHub, noReplays } from "./fake-hub.ts";
import {
  boardEvents,
  brokenContract,
  eightApps,
  emptyHub,
  longChips,
  longData,
  longEvents,
  LONG_ID,
  noEvents,
  sixtyApps,
  streamedEvent,
  type FixtureHub,
} from "./fixtures.ts";
import { LIMITS, smoothness, verdict } from "./smoothness.ts";
import { FakeRules, noRules, rulesBoard } from "./rules-fixtures.ts";
import {
  AFTER_RULES,
  BEFORE_RULES,
  LONG_APP as LONG_CONTRACT_APP,
  RULES as CONTRACT_RULES,
} from "./contracts-fixtures.ts";
import {
  auditReplays,
  boardAudit,
  emptyAudit,
  LONG_AUDIT_APP,
  linkAudit,
  longAudit,
  replayAudit,
  WEBHOOK_OFF,
  webhooks,
  type AuditFixture,
} from "./audit-fixtures.ts";

const here = import.meta.dirname;
const root = join(here, "../..");
const out = join(here, "../e2e-output");
const mac = process.platform === "darwin";
const paletteKey = mac ? "Meta+k" : "Control+k";
const WIDTH = 1440;
const HEIGHT = 900;
const themes = ["dark", "light"] as const;

const LONG_APP = "field-notes-for-the-quarterly-planning-offsite-in-the-alps";

function findChrome(): string {
  const found = [
    process.env["CHROME"],
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((p) => p !== undefined && existsSync(p));
  if (found === undefined)
    throw new Error("Chrome not found. Set CHROME to its executable path.");
  return found;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      srv.close(() => {
        if (address === null || typeof address === "string")
          reject(new Error("no port"));
        else resolve(address.port);
      });
    });
  });
}

/** A koopla-hub process on a fixed port and database. */
class Hub {
  private proc: ChildProcess | undefined;
  token = "";
  readonly base: string;
  private readonly port: number;
  private readonly db: string;

  constructor(port: number, db: string) {
    this.port = port;
    this.db = db;
    this.base = `http://127.0.0.1:${String(port)}`;
  }

  /** Starts the hub and resolves once it listens. */
  start(): Promise<void> {
    const proc = spawn(
      join(root, "bin/koopla-hub"),
      [
        "--listen",
        `127.0.0.1:${String(this.port)}`,
        "--db",
        this.db,
        "--name",
        "hub.local",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    this.proc = proc;
    return new Promise((resolve, reject) => {
      let text = "";
      proc.stderr.on("data", (chunk: Buffer) => {
        text += chunk.toString();
        const token = /^ {2}(kpl_op_[0-9a-f]{64})$/m.exec(text);
        if (token?.[1] !== undefined) this.token = token[1];
        if (text.includes("koopla-hub listening")) resolve();
      });
      proc.on("exit", (code) => {
        reject(new Error(`koopla-hub exited with ${String(code)}:\n${text}`));
      });
    });
  }

  /** Stops the hub as SIGTERM does and waits for it to exit. */
  stop(): Promise<void> {
    const proc = this.proc;
    if (proc?.exitCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      proc.removeAllListeners("exit");
      proc.on("exit", () => {
        resolve();
      });
      proc.kill("SIGTERM");
    });
  }

  /**
   * Runs koopla-hub --reset-operator-token on the same database, as an
   * operator would while the hub runs, and keeps the new token.
   */
  resetOperatorToken(): void {
    const run = spawnSync(
      join(root, "bin/koopla-hub"),
      ["--db", this.db, "--reset-operator-token"],
      { encoding: "utf8" },
    );
    const token = /^ {2}(kpl_op_[0-9a-f]{64})$/m.exec(run.stderr);
    if (run.status !== 0 || token?.[1] === undefined)
      throw new Error(`reset: ${String(run.status)}\n${run.stderr}`);
    this.token = token[1];
  }

  /** Calls the API with the operator token, or with another token. */
  async api(
    method: string,
    path: string,
    body?: unknown,
    token = this.token,
  ): Promise<Response> {
    return fetch(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  /** Creates a code and exchanges it as koopla pair does; returns the token. */
  async pair(manifest: unknown): Promise<{ secret: string; id: string }> {
    const created = (await (
      await this.api("POST", "/api/v1/pairing-codes", {})
    ).json()) as { code: string };
    return this.exchange(created.code, manifest);
  }

  /** POST /api/v1/pairings, which needs no credential. */
  async exchange(
    code: string,
    manifest: unknown,
  ): Promise<{ secret: string; id: string }> {
    const res = await fetch(`${this.base}/api/v1/pairings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, manifest }),
    });
    if (res.status !== 201)
      throw new Error(`pair: ${String(res.status)} ${await res.text()}`);
    const body = (await res.json()) as {
      secret: string;
      token: { id: string };
    };
    return { secret: body.secret, id: body.token.id };
  }

  async publish(manifest: unknown): Promise<void> {
    const res = await fetch(`${this.base}/api/v1/manifests`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(manifest),
    });
    if (res.status !== 201 && res.status !== 200) {
      throw new Error(`publish: ${String(res.status)} ${await res.text()}`);
    }
  }
}

const log: string[] = [];
const note = (line: string) => {
  log.push(line);
  console.log(line);
};

async function shot(
  page: Page,
  name: string,
  clip?: { x: number; y: number; width: number; height: number } | "full",
) {
  await page.screenshot({
    path: join(out, `${name}.png`),
    ...(clip === "full" ? { fullPage: true } : clip && { clip }),
  });
  note(`  screenshot ${name}.png`);
}

/** Two images side by side with captions, for the PR. */
async function sideBySide(
  context: BrowserContext,
  name: string,
  left: [string, string],
  right: [string, string],
) {
  const page = await context.newPage();
  const img = (file: string) =>
    `data:image/png;base64,${readFileSync(file).toString("base64")}`;
  await page.setViewportSize({ width: WIDTH * 2 + 48, height: HEIGHT + 64 });
  await page.setContent(`<body style="margin:0;background:#888;font:14px sans-serif;display:flex;gap:16px;padding:16px">
    <figure style="margin:0"><figcaption>${left[0]}</figcaption><img src="${img(left[1])}" width="${String(WIDTH)}"></figure>
    <figure style="margin:0"><figcaption>${right[0]}</figcaption><img src="${img(right[1])}" width="${String(WIDTH)}"></figure>
  </body>`);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  await page.close();
  note(`  screenshot ${name}.png`);
}

const axeSource = readFileSync(
  join(here, "../node_modules/axe-core/axe.min.js"),
  "utf8",
);

interface AxeResult {
  violations: { id: string; impact: string; nodes: { target: string[] }[] }[];
}

/**
 * The Settings code box's KPL-•••-••• placeholder: aria-hidden and
 * decorative, so exempt from contrast (BORG-438 spec §6, WCAG 1.4.3
 * "incidental"). The report names it on every run.
 */
const DECORATIVE = [
  'section[aria-labelledby="pair-heading"] p[aria-hidden="true"]',
];

/** axe-core on the whole page, colour contrast included. */
async function axe(page: Page, label: string): Promise<number> {
  await page.evaluate(axeSource);
  const result = await page.evaluate(
    (exclude) =>
      (
        window as unknown as {
          axe: {
            run: (context: unknown, options: unknown) => Promise<AxeResult>;
          };
        }
      ).axe.run({ exclude: exclude.map((e) => [e]) }, {}),
    DECORATIVE,
  );
  const found = result.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  note(
    `  axe ${label}: ${found.length === 0 ? "no violations" : found.join("; ")}`,
  );
  return found.length;
}

/** Pastes a token into the sign-in panel and submits it with Enter. */
async function signIn(page: Page, token: string): Promise<void> {
  const field = page.getByLabel("Token", { exact: true });
  await field.fill(token);
  await field.press("Enter");
}

/** The focused element's role and accessible name, as a screen reader hears it. */
const focused = async (page: Page) =>
  (await page.evaluate(() => document.activeElement === document.body))
    ? "body"
    : ((await page.locator(":focus").ariaSnapshot()).split("\n")[0] ?? "")
        .replace(/^- /, "")
        .replace(/:$/, "");

/**
 * Where the shell's rows sit and how tall they are, in CSS pixels, measured
 * on Dashboard.dc.html in Chrome at 1440×900 (design review of #16).
 */
const ARTBOARD = {
  "brand row height": 23,
  "hub card height": 58,
  "nav item height": 36,
  "nav start y": 145,
  "Apps item y": 183,
  "h1 height": 31,
} as const;

/** Measures the shell against ARTBOARD; returns the number of mismatches. */
async function measure(page: Page, theme: string): Promise<number> {
  const box = async (selector: string) => {
    const b = await page.locator(selector).first().boundingBox();
    if (!b) throw new Error(`no box for ${selector}`);
    return b;
  };
  const brand = await box("aside > div >> nth=0");
  const card = await box('aside [role="group"]');
  const nav = page.locator('nav[aria-label="Main"] a');
  const first = await nav.nth(0).boundingBox();
  const apps = await nav.nth(1).boundingBox();
  const h1 = await box("main h1");
  if (!first || !apps) throw new Error("no nav items");
  const got: Record<keyof typeof ARTBOARD, number> = {
    "brand row height": brand.height,
    "hub card height": card.height,
    "nav item height": first.height,
    "nav start y": first.y,
    "Apps item y": apps.y,
    "h1 height": h1.height,
  };
  let off = 0;
  for (const [name, want] of Object.entries(ARTBOARD)) {
    const have = Math.round(got[name as keyof typeof ARTBOARD] * 10) / 10;
    const ok = Math.abs(have - want) <= 0.5;
    if (!ok) off++;
    note(
      `  ${name} ${theme}: ${String(have)} (artboard ${String(want)})${ok ? "" : " ✗"}`,
    );
  }
  return off;
}

/**
 * Settings › Pairing and tokens (BORG-438 spec §7): every state next to the
 * artboard, axe on each, the two "Done when" checks against the real hub,
 * and the keyboard walkthrough. Returns the number of axe violations.
 */
async function settings(
  page: Page,
  context: BrowserContext,
  hub: Hub,
  theme: string,
  later: unknown,
  shopSecret: string,
): Promise<number> {
  note(`\n### Settings, ${theme}`);
  note(`  axe skips the decorative placeholder: ${DECORATIVE.join(", ")}`);
  let violations = 0;
  const card = page.getByRole("region", { name: "Pair a new app" });
  const table = page.getByRole("table", { name: "App tokens" });
  const create = card.getByRole("button", {
    name: /^(Create pairing code|New code)$/,
  });

  await page.goto(`${hub.base}/settings`);
  await table.getByText("forms").waitFor();
  note(`  /settings opens ${page.url().replace(hub.base, "")}`);
  await page.evaluate(() => document.fonts.ready);
  await shot(page, `settings-no-code-${theme}`);
  violations += await axe(page, `settings no code ${theme}`);

  await create.click();
  await card
    .getByText(/^KPL-[A-Z2-9]{3}-/)
    .first()
    .waitFor();
  await page.waitForTimeout(400);
  await shot(page, `settings-active-${theme}`);
  violations += await axe(page, `settings active code ${theme}`);
  await sideBySide(
    context,
    `settings-vs-artboard-${theme}`,
    [
      `Build, ${theme}, active code and 6 tokens`,
      join(out, `settings-active-${theme}.png`),
    ],
    [
      "Artboard (dark only)",
      join(root, "design/artboards/dashboard/settings.png"),
    ],
  );
  if (theme !== "dark") return violations;

  // The table keeps its semantics in Chrome with grid rows.
  const headers = await table.getByRole("columnheader").allTextContents();
  const rows = await table.getByRole("row").count();
  note(
    `  table in Chrome: ${String(rows)} rows, headers ${JSON.stringify(headers)}`,
  );

  note(
    "\n#### Done when: a code from the dashboard pairs, and the list shows it",
  );
  const code =
    (await card
      .getByText(/^KPL-[A-Z2-9]{3}-/)
      .first()
      .textContent()) ?? "";
  await hub.exchange(code, later);
  await card.getByText(/Used by field-notes at/).waitFor({ timeout: 5_000 });
  await table
    .getByText("field-notes", { exact: true })
    .waitFor({ timeout: 5_000 });
  note(
    `  exchanged ${code} through POST /api/v1/pairings: the card says used and the list shows field-notes, with no reload`,
  );
  await shot(page, `settings-used-${theme}`);

  note("\n#### Done when: a revoked token fails its next request");
  const before = await hub.api(
    "GET",
    "/api/v1/call-keys",
    undefined,
    shopSecret,
  );
  note(`  a request with shop's token before: ${String(before.status)}`);
  await table.getByRole("button", { name: /^Revoke token for shop/ }).click();
  await page.getByRole("button", { name: "Cancel" }).waitFor();
  await shot(page, `settings-confirm-${theme}`);
  violations += await axe(page, `settings confirmation row ${theme}`);
  note(`  confirmation open, focus ${await focused(page)}`);
  await page.getByRole("button", { name: "Revoke token", exact: true }).click();
  await table.getByText("Revoked just now").waitFor();
  await page.waitForTimeout(300);
  note(`  revoked, focus ${await focused(page)}`);
  await shot(page, `settings-revoked-${theme}`);
  violations += await axe(page, `settings revoked row ${theme}`);
  const after = await hub.api(
    "GET",
    "/api/v1/call-keys",
    undefined,
    shopSecret,
  );
  note(
    `  the next request with it: ${String(after.status)}${after.status === 401 ? "" : " ✗"}`,
  );
  if (after.status !== 401) violations++;

  note("\n#### Expired, with the browser's clock moved on");
  const clockPage = await context.newPage();
  await clockPage.clock.install();
  await clockPage.goto(`${hub.base}/settings/pairing`);
  const clockCard = clockPage.getByRole("region", { name: "Pair a new app" });
  await clockCard.getByRole("button", { name: "Create pairing code" }).click();
  await clockCard
    .getByText(/^KPL-[A-Z2-9]{3}-/)
    .first()
    .waitFor();
  await clockPage.clock.runFor(9 * 60_000 + 1_000);
  await clockCard.getByText("0:59").waitFor();
  note(
    `  at 0:59 the live region says "${(await clockPage.getByRole("status").last().textContent()) ?? ""}"`,
  );
  await clockPage.clock.runFor(60_000);
  await clockCard.getByText("Expired. Create a new code.").waitFor();
  await clockPage.evaluate(() => document.fonts.ready);
  // The card only: ten fake minutes also drop the stream, and the banner's
  // entrance animation stays paused on the fake clock.
  await clockCard.screenshot({
    path: join(out, `settings-expired-${theme}.png`),
  });
  note(`  screenshot settings-expired-${theme}.png`);
  await clockPage.close();

  note("\n#### Empty, error and loading, with the token list stubbed");
  const stub = async (name: string, answer: Parameters<Page["route"]>[1]) => {
    await page.route("**/api/v1/tokens", answer);
    await page.reload();
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForTimeout(name === "error" ? 1_800 : 500);
    await page.evaluate(() => document.fonts.ready);
    await shot(page, `settings-${name}-${theme}`);
    if (name !== "loading")
      violations += await axe(page, `settings ${name} ${theme}`);
    await page.unroute("**/api/v1/tokens");
  };
  await stub("empty", (route) => route.fulfill({ json: { tokens: [] } }));
  await stub("error", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "https://koopla.dev/docs/errors/internal",
        title: "Internal error",
        status: 500,
        detail: "The database can't be read.",
        code: "internal",
      }),
    }),
  );
  await stub("loading", () => undefined);

  note("\n#### 390px wide");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${hub.base}/settings/pairing`);
  await table.getByText("invoicer").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: join(out, `settings-390-${theme}.png`),
    fullPage: true,
  });
  note(`  screenshot settings-390-${theme}.png`);
  violations += await axe(page, `settings 390px ${theme}`);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const scroll = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    const ok = scroll <= width;
    if (!ok) violations++;
    note(
      `  reflow at ${String(width)}px: page is ${String(scroll)}px wide${ok ? "" : " ✗"}`,
    );
  }
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });

  note("\n#### Keyboard walkthrough");
  await page.goto(`${hub.base}/settings/pairing`);
  await table.getByText("invoicer").first().waitFor();
  await create.click();
  await card
    .getByText(/^KPL-[A-Z2-9]{3}-/)
    .first()
    .waitFor();
  note(`  after Create pairing code, focus ${await focused(page)}`);
  await page.getByRole("link", { name: "Pairing and tokens" }).focus();
  note(`  start → ${await focused(page)}`);
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("Tab");
    note(`  Tab → ${await focused(page)}`);
  }
  return violations;
}

/**
 * Create CI token (BORG-482 spec §7): the panel choosing an app, the secret
 * shown once, the CI token's row and its confirmation row next to the
 * artboard, the panel at 375px, axe on each, and the issue's "Done when":
 * koopla test passes with the dashboard's token and is refused once it is
 * revoked. Returns the number of axe violations and failed checks.
 */
async function ciToken(
  page: Page,
  context: BrowserContext,
  hub: Hub,
  theme: string,
  manifest: unknown,
): Promise<number> {
  note(`\n### Settings, Create CI token, ${theme}`);
  let bad = 0;
  const table = page.getByRole("table", { name: "App tokens" });
  const panel = page.getByRole("region", { name: /CI token/ });
  const artboard = join(root, "design/artboards/dashboard/settings.png");
  const app = "invoicer";

  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await page.goto(`${hub.base}/settings/pairing`);
  await table.getByText(app).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("button", { name: "Create CI token" }).click();
  await panel.waitFor();
  await page.waitForTimeout(400);
  note(`  opened, focus ${await focused(page)}`);
  await shot(page, `settings-ci-choose-${theme}`);
  bad += await axe(page, `settings CI token choosing ${theme}`);
  await sideBySide(
    context,
    `settings-ci-choose-vs-artboard-${theme}`,
    [
      `Build, ${theme}, choosing an app`,
      join(out, `settings-ci-choose-${theme}.png`),
    ],
    ["Artboard (dark only; no panel on the board)", artboard],
  );

  await panel.getByRole("button", { name: "Create token" }).click();
  note(
    `  Create token with no app: "${(await panel.getByRole("alert").first().textContent()) ?? ""}", focus ${await focused(page)}`,
  );
  await panel.getByRole("combobox", { name: "App" }).selectOption(app);
  await panel.getByRole("button", { name: "Create token" }).click();
  const secretBox = panel.locator("code").first();
  await panel.getByRole("button", { name: "Copy secret" }).waitFor();
  const secret = (await secretBox.textContent()) ?? "";
  const prefix = secret.slice(0, "kpl_ci_".length + 4);
  note(
    `  created: ${/^kpl_ci_[0-9a-f]{64}$/.test(secret) ? "kpl_ci_ and 64 hex characters" : "✗ unexpected secret"}, focus ${await focused(page)}`,
  );
  if (!/^kpl_ci_[0-9a-f]{64}$/.test(secret)) bad++;
  await page.keyboard.press("Escape");
  const kept = await secretBox.isVisible();
  if (!kept) bad++;
  note(`  Esc while the secret shows: ${kept ? "still shown" : "✗ closed"}`);
  await shot(page, `settings-ci-created-${theme}`);
  bad += await axe(page, `settings CI token created ${theme}`);
  await sideBySide(
    context,
    `settings-ci-created-vs-artboard-${theme}`,
    [
      `Build, ${theme}, the secret shown once`,
      join(out, `settings-ci-created-${theme}.png`),
    ],
    ["Artboard (dark only; no panel on the board)", artboard],
  );
  const stored = await page.evaluate(
    (s) =>
      [localStorage, sessionStorage].some((store) =>
        Object.keys(store).some((k) => (store.getItem(k) ?? "").includes(s)),
      ) || location.href.includes(s),
    secret,
  );
  if (stored) bad++;
  note(`  secret in storage or the URL: ${stored ? "✗ yes" : "no"}`);

  note("\n#### Done when: koopla test in CI works with it");
  const dir = mkdtempSync(join(tmpdir(), "koopla-ci-"));
  writeFileSync(join(dir, "koopla.json"), JSON.stringify(manifest, null, 2));
  const koopla = (token: string) =>
    spawnSync(process.execPath, [join(root, "cli/dist/main.js"), "test"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        KOOPLA_HUB: hub.base,
        KOOPLA_TOKEN: token,
        NO_COLOR: "1",
      },
    });
  const passed = koopla(secret);
  note(
    `  koopla test with the dashboard's CI token: exit ${String(passed.status)}${passed.status === 0 ? "" : ` ✗\n${passed.stdout}${passed.stderr}`}`,
  );
  if (passed.status !== 0) bad++;
  const other = await hub.api("GET", "/api/v1/tokens", undefined, secret);
  note(
    `  the CI token on GET /api/v1/tokens: ${String(other.status)}${other.status === 403 ? "" : " ✗"}`,
  );
  if (other.status !== 403) bad++;

  await panel.getByRole("button", { name: "Done" }).click();
  note(`  Done, focus ${await focused(page)}`);
  const row = table.getByRole("row").filter({ hasText: `${prefix}…` });
  await row.waitFor();
  await row.scrollIntoViewIfNeeded();
  await shot(page, `settings-ci-row-${theme}`);
  await sideBySide(
    context,
    `settings-ci-row-vs-artboard-${theme}`,
    [
      `Build, ${theme}, the CI token under ${app}`,
      join(out, `settings-ci-row-${theme}.png`),
    ],
    ["Artboard (dark only)", artboard],
  );
  await row
    .getByRole("button", { name: `Revoke CI token for ${app} (${prefix}…)` })
    .click();
  await page.getByRole("button", { name: "Cancel" }).waitFor();
  await shot(page, `settings-ci-confirm-${theme}`);
  bad += await axe(page, `settings CI token confirmation row ${theme}`);
  await sideBySide(
    context,
    `settings-ci-confirm-vs-artboard-${theme}`,
    [
      `Build, ${theme}, revoking a CI token`,
      join(out, `settings-ci-confirm-${theme}.png`),
    ],
    ["Artboard (dark only)", artboard],
  );
  await page.getByRole("button", { name: "Revoke token", exact: true }).click();
  await row.getByText("Revoked just now").waitFor();
  note(
    `  revoked, the live region says "${(await page.getByRole("status").last().textContent()) ?? ""}"`,
  );
  const refused = koopla(secret);
  note(
    `  koopla test with it after the revoke: exit ${String(refused.status)}${refused.status === 1 ? "" : " ✗"}`,
  );
  if (refused.status !== 1) bad++;
  rmSync(dir, { recursive: true, force: true });

  note("\n#### 375px wide");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${hub.base}/settings/pairing`);
  await table.getByText(app).first().waitFor();
  await page.getByRole("button", { name: "Create CI token" }).click();
  await panel.waitFor();
  await page.waitForTimeout(400);
  await page.evaluate(() => document.fonts.ready);
  await panel.screenshot({
    path: join(out, `settings-ci-375-choose-${theme}.png`),
  });
  note(`  screenshot settings-ci-375-choose-${theme}.png`);
  bad += await axe(page, `settings CI token 375px ${theme}`);
  await panel.getByRole("combobox", { name: "App" }).selectOption(app);
  await panel.getByRole("button", { name: "Create token" }).click();
  await panel.getByRole("button", { name: "Copy secret" }).waitFor();
  await panel.screenshot({
    path: join(out, `settings-ci-375-created-${theme}.png`),
  });
  note(`  screenshot settings-ci-375-created-${theme}.png`);
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    const scroll = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    if (scroll > width) bad++;
    note(
      `  reflow at ${String(width)}px: page is ${String(scroll)}px wide${scroll > width ? " ✗" : ""}`,
    );
  }
  // Leave the hub as it was for the next theme.
  const left = (await (await hub.api("GET", "/api/v1/tokens")).json()) as {
    tokens: { id: string; kind: string }[];
  };
  for (const t of left.tokens.filter((t) => t.kind === "ci"))
    await hub.api("DELETE", `/api/v1/tokens/${t.id}`);
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  return bad;
}

/** One element's screenshot, for the pairing panel's states. */
async function shotOf(locator: Locator, name: string) {
  await locator.screenshot({ path: join(out, `${name}.png`) });
  note(`  screenshot ${name}.png`);
}

const problem = (status: number, title: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({ code: "unavailable", title, status }),
});

/**
 * Answers the app list, traffic, tokens, rules and manifests from a fixture
 * hub; the real hub still serves the session, the hub card and the stream.
 */
async function serve(context: BrowserContext, fixture: FixtureHub) {
  await context.route(
    /\/api\/v1\/(apps|traffic|tokens|rules)(\/[^?]*)?(\?.*)?$/,
    (route: Route) => {
      const path = new URL(route.request().url()).pathname;
      const manifest = /^\/api\/v1\/apps\/([^/]+)\/manifests\/[^/]+$/.exec(
        path,
      );
      const body =
        path === "/api/v1/apps"
          ? { apps: fixture.apps }
          : path === "/api/v1/traffic"
            ? fixture.traffic
            : path === "/api/v1/tokens"
              ? { tokens: fixture.tokens }
              : path === "/api/v1/rules"
                ? fixture.rules
                : manifest?.[1] !== undefined
                  ? fixture.manifests[decodeURIComponent(manifest[1])]
                  : undefined;
      return body === undefined
        ? route.fulfill(problem(404, "Not found."))
        : route.fulfill({ json: body });
    },
  );
}

/** A signed-in context in the theme, optionally on a fixture hub. */
async function signedIn(
  browser: Browser,
  hub: Hub,
  theme: (typeof themes)[number],
  fixture?: FixtureHub,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    colorScheme: theme,
  });
  const signIn = await context.request.post(`${hub.base}/api/v1/session`, {
    headers: { Authorization: `Bearer ${hub.token}` },
  });
  if (signIn.status() !== 204)
    throw new Error(`sign in: ${String(signIn.status())}`);
  if (fixture) await serve(context, fixture);
  const page = await context.newPage();
  return { context, page };
}

async function visit(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Let the first traffic and manifests land and the chips settle.
  await page.waitForTimeout(400);
}

/**
 * Boxes on Overview's artboards, in CSS pixels, measured in Chrome at 1440
 * wide on Dashboard.dc.html (8 apps) and OverviewScale.dc.html (56 apps).
 * Stat cards are compared by height only.
 */
const OVERVIEW_BOXES = {
  "stat card height, 8 apps": 138,
  "chip width": 135.5,
  "chip height": 54,
  "stat card height, 60 apps": 127,
  "cluster width": 162.6,
  "cluster height, two dot rows": 85.8,
  "cluster height, one dot row": 73.3,
} as const;

/** Compares one box against OVERVIEW_BOXES within 1px; returns 1 if off. */
async function box(
  page: Page,
  locator: Locator,
  name: keyof typeof OVERVIEW_BOXES,
  side: "width" | "height",
  theme: string,
): Promise<number> {
  const b = await locator.boundingBox();
  const have = b === null ? NaN : Math.round(b[side] * 10) / 10;
  const want = OVERVIEW_BOXES[name];
  const ok = Math.abs(have - want) <= 1;
  note(
    `  ${name} ${theme}: ${String(have)} (artboard ${String(want)})${ok ? "" : " ✗"}`,
  );
  return ok ? 0 : 1;
}

/**
 * Overview and Apps on the fixture hubs (the Designer's spec §8): every
 * state's screenshot beside its artboard, axe on each, and the pill's height.
 * Returns the number of axe violations plus mismatches.
 */
async function pages(browser: Browser, hub: Hub): Promise<number> {
  let bad = 0;
  const art = (name: string) =>
    join(root, `design/artboards/dashboard/${name}.png`);
  for (const theme of themes) {
    note(`\n## Overview and Apps, ${theme}`);
    const at = (fixture: FixtureHub) => signedIn(browser, hub, theme, fixture);

    note("\n### 8 apps");
    {
      const { context, page } = await at(eightApps(Date.now()));
      await visit(page, `${hub.base}/`);
      await shot(page, `overview-8-apps-${theme}`, "full");
      bad += await axe(page, `overview 8 apps ${theme}`);
      const pill = await page
        .getByText("Hub online")
        .locator("..")
        .boundingBox();
      const search = await page
        .getByRole("button", { name: /Search apps, rules, events/ })
        .boundingBox();
      const same = pill?.height === 38 && search?.height === 38;
      if (!same) bad++;
      note(
        `  pill height ${theme}: ${String(pill?.height)}, search button ${String(search?.height)} (spec 38)${same ? "" : " ✗"}`,
      );
      const card = page.getByText("Apps online", { exact: true }).locator("..");
      const chip = page
        .getByRole("group", { name: "Apps" })
        .getByRole("button", { name: /^shop/ });
      bad += await box(page, card, "stat card height, 8 apps", "height", theme);
      bad += await box(page, chip, "chip width", "width", theme);
      bad += await box(page, chip, "chip height", "height", theme);
      await sideBySide(
        context,
        `overview-8-apps-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `overview-8-apps-${theme}.png`)],
        ["Artboard (dark only)", art("overview")],
      );
      await page
        .getByRole("group", { name: "Apps" })
        .getByRole("button", { name: /^budget/ })
        .click();
      await page.waitForTimeout(300);
      await shot(page, `overview-8-apps-budget-${theme}`, "full");

      await visit(page, `${hub.base}/apps/budget`);
      await shot(page, `apps-focus-${theme}`);
      bad += await axe(page, `apps focus ${theme}`);
      await sideBySide(
        context,
        `apps-focus-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `apps-focus-${theme}.png`)],
        ["Artboard (dark only)", art("apps-focus")],
      );
      await visit(page, `${hub.base}/apps/invoicer`);
      await shot(page, `apps-focus-8-invoicer-${theme}`, "full");
      await visit(page, `${hub.base}/apps/no-such-app`);
      await shot(page, `apps-unknown-id-${theme}`);
      await context.close();
    }

    note("\n### 60 apps in 6 groups");
    {
      const { context, page } = await at(sixtyApps(Date.now()));
      await visit(page, `${hub.base}/`);
      await shot(page, `overview-60-apps-${theme}`, "full");
      bad += await axe(page, `overview 60 apps ${theme}`);
      // A cluster's box is its name button's parent.
      const cluster = (name: string) =>
        page
          .getByRole("button", { name: new RegExp(`^${name}, `) })
          .locator("../..");
      bad += await box(
        page,
        page.getByText("Apps online", { exact: true }).locator(".."),
        "stat card height, 60 apps",
        "height",
        theme,
      );
      bad += await box(
        page,
        cluster("Finance"),
        "cluster width",
        "width",
        theme,
      );
      bad += await box(
        page,
        cluster("Finance"),
        "cluster height, two dot rows",
        "height",
        theme,
      );
      bad += await box(
        page,
        cluster("Support"),
        "cluster height, one dot row",
        "height",
        theme,
      );
      await sideBySide(
        context,
        `overview-60-apps-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `overview-60-apps-${theme}.png`)],
        ["Artboard (dark only)", art("overview-56-apps")],
      );
      await visit(page, `${hub.base}/apps?view=table`);
      await shot(page, `apps-table-${theme}`);
      bad += await axe(page, `apps table ${theme}`);
      await sideBySide(
        context,
        `apps-table-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `apps-table-${theme}.png`)],
        ["Artboard (dark only)", art("apps-table")],
      );
      await visit(page, `${hub.base}/apps?group=Finance`);
      await shot(page, `apps-focus-60-finance-${theme}`);
      // DashboardScale.dc.html focuses invoicer; AppsRules.dc.html lists lanes.
      await visit(page, `${hub.base}/apps/invoicer`);
      await shot(page, `apps-focus-60-invoicer-${theme}`);
      bad += await axe(page, `apps focus 60 invoicer ${theme}`);
      await sideBySide(
        context,
        `apps-focus-60-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `apps-focus-60-invoicer-${theme}.png`)],
        ["Artboard (dark only)", art("apps-focus")],
      );
      await shot(page, `apps-focus-60-invoicer-table-${theme}`, "full");
      await visit(page, `${hub.base}/apps?view=lanes`);
      await shot(page, `apps-rule-lanes-${theme}`);
      bad += await axe(page, `apps rule lanes ${theme}`);
      await sideBySide(
        context,
        `apps-rule-lanes-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `apps-rule-lanes-${theme}.png`)],
        ["Artboard (dark only)", art("apps-rule-lanes")],
      );
      await visit(page, `${hub.base}/apps?view=lanes&q=old`);
      await shot(page, `apps-rule-lanes-filtered-${theme}`);
      await context.close();
    }

    note("\n### Long data");
    {
      const { context, page } = await at(longData(Date.now()));
      await visit(page, `${hub.base}/`);
      await shot(page, `overview-9-groups-${theme}`, "full");
      bad += await axe(page, `overview 9 groups ${theme}`);
      await page.getByRole("button", { name: /^Other/ }).click();
      await page.waitForTimeout(300);
      await shot(page, `overview-9-groups-other-${theme}`, "full");
      await visit(page, `${hub.base}/apps?view=table`);
      await shot(page, `apps-table-8-scopes-${theme}`);
      await page.getByRole("button", { name: "+6 more" }).click();
      await shot(page, `apps-table-8-scopes-expanded-${theme}`);
      bad += await axe(page, `apps table expanded ${theme}`);
      await visit(page, `${hub.base}/apps/${LONG_ID}`);
      await shot(page, `apps-focus-long-id-${theme}`, "full");
      await visit(page, `${hub.base}/apps?view=lanes`);
      await shot(page, `apps-rule-lanes-long-${theme}`);
      await context.close();
    }
    {
      const { context, page } = await at(longChips(Date.now()));
      await visit(page, `${hub.base}/`);
      await shot(page, `overview-long-id-${theme}`, "full");
      await context.close();
    }

    note("\n### 0 apps");
    {
      const { context, page } = await at(emptyHub(Date.now()));
      await visit(page, `${hub.base}/`);
      await shot(page, `overview-0-apps-${theme}`, "full");
      bad += await axe(page, `overview 0 apps ${theme}`);
      await visit(page, `${hub.base}/apps`);
      await shot(page, `apps-0-apps-${theme}`);
      await context.close();
    }
    {
      // Apps but no rule set yet.
      const { context, page } = await at(longChips(Date.now()));
      await visit(page, `${hub.base}/apps?view=lanes`);
      await shot(page, `apps-rule-lanes-empty-${theme}`);
      await visit(page, `${hub.base}/`);
      await shot(page, `overview-no-rules-${theme}`, "full");
      await context.close();
    }

    note("\n### Pairing, on the real hub");
    {
      const { context, page } = await signedIn(browser, hub, theme);
      await visit(page, `${hub.base}/apps?pair=true`);
      const panel = page.getByRole("region", { name: "Pair a new app" });
      await shotOf(panel, `pairing-idle-${theme}`);
      await panel.getByRole("button", { name: "Create pairing code" }).click();
      const code = panel.getByText(/^KPL-[A-Z2-9]{3}-/).first();
      await code.waitFor();
      await shotOf(panel, `pairing-active-${theme}`);
      bad += await axe(page, `pairing active ${theme}`);
      // An app uses the code: the stream's pairing-codes message shows Used.
      const app = `journal-${theme}`;
      const paired = await fetch(`${hub.base}/api/v1/pairings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: await code.textContent(),
          manifest: {
            koopla: "0.1",
            app,
            version: "0.1.0",
            transport: { kind: "websocket" },
          },
        }),
      });
      if (paired.status !== 201)
        throw new Error(
          `pair: ${String(paired.status)} ${await paired.text()}`,
        );
      await panel
        .getByText(`Used by ${app} at`, { exact: false })
        .waitFor({ timeout: 5_000 });
      await shotOf(panel, `pairing-used-${theme}`);
      await context.close();
    }
    {
      const { context, page } = await signedIn(browser, hub, theme);
      // A code that lives 3 s, then the hub answers expired.
      const createdAt = Date.now();
      const expiresAt = createdAt + 3_000;
      const created = {
        id: "pc_e2e",
        code: "KPL-7Q4-M2X",
        scopes: ["actions:serve", "contracts:publish", "events:publish"],
        createdAt: new Date(createdAt).toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
        status: "active",
      };
      let fail = true;
      await context.route(/\/api\/v1\/pairing-codes(\/pc_e2e)?$/, (route) => {
        if (route.request().method() === "POST") {
          if (fail) {
            fail = false;
            return route.fulfill(problem(503, "The hub is shutting down."));
          }
          return route.fulfill({ status: 201, json: created });
        }
        return route.fulfill({
          json: {
            ...created,
            status: Date.now() < expiresAt ? "active" : "expired",
          },
        });
      });
      await visit(page, `${hub.base}/apps?pair=true`);
      const panel = page.getByRole("region", { name: "Pair a new app" });
      await panel.getByRole("button", { name: "Create pairing code" }).click();
      await panel.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
      await shotOf(panel, `pairing-error-${theme}`);
      bad += await axe(page, `pairing error ${theme}`);
      await panel.getByRole("button", { name: "Create pairing code" }).click();
      await panel
        .getByText("Expired. Create a new code.")
        .waitFor({ timeout: 6_000 });
      await shotOf(panel, `pairing-expired-${theme}`);
      await context.close();
    }

    if (theme === "dark") {
      note("\n### Keyboard walkthrough, Overview and Apps");
      const { context, page } = await at(eightApps(Date.now()));
      await visit(page, `${hub.base}/`);
      await page.getByRole("heading", { level: 1 }).focus();
      for (let i = 0; i < 16; i++) {
        await page.keyboard.press("Tab");
        note(`  Tab → ${await focused(page)}`);
      }
      await page
        .getByRole("group", { name: "Apps" })
        .getByRole("button", { name: /^notes/ })
        .focus();
      await page.keyboard.press("Enter");
      note(
        `  Enter on notes → ${page.url().replace(hub.base, "")}, app panel heading "${(await page.getByRole("heading", { level: 2, name: "notes" }).textContent()) ?? ""}"`,
      );
      await visit(page, `${hub.base}/apps`);
      await page.getByRole("heading", { level: 1 }).focus();
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        note(`  Tab → ${await focused(page)}`);
      }
      await page.getByRole("tab", { name: "Focus" }).focus();
      await page.keyboard.press("ArrowRight");
      note(
        `  → on the tabs → ${page.url().replace(hub.base, "")}, focus ${await focused(page)}`,
      );
      await page.keyboard.press("Home");
      note(`  Home → focus ${await focused(page)}`);
      const filter = page.getByRole("searchbox", { name: "Filter apps" });
      await filter.focus();
      await page.keyboard.type("bud");
      note(
        `  type "bud" in the filter → ${page.url().replace(hub.base, "")}, list ${String(await page.getByRole("region", { name: "App list" }).getByRole("link").count())} app(s)`,
      );
      await page.keyboard.press("Tab");
      note(`  Tab → ${await focused(page)}`);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      note(
        `  Enter → ${page.url().replace(hub.base, "")}, focus ${await focused(page)}`,
      );

      // Focus's connections: through the nodes, then Enter on one.
      await visit(page, `${hub.base}/apps/invoicer`);
      const graph = page.getByRole("group", {
        name: "Connections of invoicer",
      });
      await graph.getByRole("button").first().focus();
      note(`  focus the first connection → ${await focused(page)}`);
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press("Tab");
        note(`  Tab → ${await focused(page)}`);
      }
      await graph.getByRole("button").first().focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      note(
        `  Enter → ${page.url().replace(hub.base, "")}, focus ${await focused(page)}`,
      );
      await page.getByRole("tab", { name: "Focus" }).focus();
      await page.keyboard.press("ArrowRight");
      note(
        `  → on the tabs → ${page.url().replace(hub.base, "")}, focus ${await focused(page)}`,
      );

      // Pair an app → Create → Copy → Close, by keyboard only.
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByRole("button", { name: "Pair an app" }).focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      note(`  Enter on Pair an app → focus ${await focused(page)}`);
      await page.keyboard.press("Tab");
      note(`  Tab → ${await focused(page)}`);
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Copy command" }).waitFor();
      note(`  Enter → code shown, focus ${await focused(page)}`);
      await page.getByRole("button", { name: "Copy command" }).focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      note(
        `  Enter on Copy command → clipboard "${await page.evaluate(() => navigator.clipboard.readText())}", live region "${(await page.getByRole("status").last().textContent()) ?? ""}"`,
      );
      await page.getByRole("button", { name: "Close pairing panel" }).focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      note(`  Enter on Close → focus ${await focused(page)}`);
      await context.close();

      // Clusters → group panel → an app, then "+N more" in the table.
      const large = await at(longData(Date.now()));
      await visit(large.page, `${hub.base}/`);
      await large.page.getByRole("button", { name: /^Sales, / }).focus();
      note(`  focus a cluster → ${await focused(large.page)}`);
      await large.page.keyboard.press("Enter");
      await large.page.waitForTimeout(100);
      note(
        `  Enter → ${large.page.url().replace(hub.base, "")}, panel "${(await large.page.getByRole("heading", { level: 2, name: "Sales" }).textContent()) ?? ""}"`,
      );
      const firstApp = large.page
        .locator(`section[aria-labelledby$="-name"] li a`)
        .first();
      await firstApp.focus();
      note(`  focus the panel's first app → ${await focused(large.page)}`);
      await large.page.keyboard.press("Enter");
      await large.page
        .getByRole("heading", { level: 1, name: "Apps" })
        .waitFor();
      await large.page.waitForTimeout(100);
      note(
        `  Enter → ${large.page.url().replace(hub.base, "")}, focus ${await focused(large.page)}`,
      );
      await visit(large.page, `${hub.base}/apps?view=table`);
      const more = large.page.getByRole("button", { name: "+6 more" });
      await more.focus();
      await large.page.keyboard.press("Enter");
      note(
        `  Enter on "+6 more" → focus ${await focused(large.page)}, expanded ${String(await large.page.locator("[aria-expanded=true]", { hasText: "Show less" }).count())}`,
      );
      await large.context.close();

      // "+N more" on a side of the graph focuses the full table.
      const busy = await at(sixtyApps(Date.now()));
      await visit(busy.page, `${hub.base}/apps/warehouse-sync`);
      const moreNode = busy.page.getByRole("button", {
        name: /more apps send to warehouse-sync/,
      });
      await moreNode.focus();
      note(`  focus "+N more" → ${await focused(busy.page)}`);
      await busy.page.keyboard.press("Enter");
      await busy.page.waitForTimeout(100);
      note(
        `  Enter → focus ${await focused(busy.page)}, ${String((await busy.page.getByRole("table", { name: "Connections of warehouse-sync" }).getByRole("row").count()) - 1)} rows`,
      );
      await shot(busy.page, `apps-focus-more-${theme}`);
      await busy.context.close();
    }
  }
  return bad;
}

/**
 * Events and the Overview event panels on the fake hub (BORG-405 spec §11):
 * every state's screenshot, axe on each, the keyboard log, and then the
 * smoothness check (ADR-0015 §13). Returns the number of axe violations
 * plus smoothness failures.
 */
async function eventsPages(browser: Browser): Promise<number> {
  let bad = 0;
  const art = (name: string) =>
    join(root, `design/artboards/dashboard/${name}.png`);
  const now = Date.now();
  const board = boardEvents(now);
  const long = longEvents(now);
  const fake = new FakeHub(eightApps(now), board);
  await fake.start();
  try {
    for (const theme of themes) {
      note(`\n## Events, ${theme}`);
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        colorScheme: theme,
      });
      const page = await context.newPage();
      const at = async (
        path: string,
        name: string,
        full = false,
        waitFor: readonly string[] = [],
      ) => {
        await visit(page, `${fake.base}${path}`);
        // An error shows after the query's one retry, a second later.
        for (const text of waitFor)
          await page.getByText(text).waitFor({ timeout: 5_000 });
        await shot(page, `${name}-${theme}`, full ? "full" : undefined);
        bad += await axe(page, `${name} ${theme}`);
      };
      const reset = () => {
        fake.apps = eightApps(now);
        fake.events = board;
        fake.answers = { list: "fixture", detail: "fixture", stats: "fixture" };
      };

      note("\n### Rows");
      reset();
      await at(`/events?event=${board.ids.failed}`, "events-failed");
      await sideBySide(
        context,
        `events-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `events-failed-${theme}.png`)],
        ["Artboard (dark only)", art("events")],
      );
      await at(`/events?event=${board.ids.twoRules}`, "events-two-rules");
      await at(`/events?event=${board.ids.retrying}`, "events-retrying");
      await at(`/events?event=${board.ids.invalid}`, "events-invalid");
      await at(`/events?event=${board.ids.unmatched}`, "events-unmatched");
      await at("/events?app=budget&status=problems", "events-budget-problems");

      note("\n### A paused rule (ADR-0022)");
      await at(
        `/events?status=paused&event=${board.ids.paused}`,
        "events-paused-rule",
      );

      note("\n### Paused");
      await visit(page, `${fake.base}/events`);
      await page.getByRole("button", { name: "Live, pause" }).click();
      fake.activity(
        Array.from({ length: 37 }, (_, i) =>
          streamedEvent(Date.now() + i, 5_000 + i),
        ),
      );
      await page
        .getByRole("button", { name: "37 new events · Resume" })
        .waitFor();
      await shot(page, `events-paused-37-${theme}`);
      bad += await axe(page, `events paused ${theme}`);

      note("\n### States");
      fake.events = noEvents(now);
      await at("/events", "events-empty");
      reset();
      await at("/events?q=no-such-event", "events-no-match");
      fake.answers.list = "loading";
      await at("/events", "events-loading");
      fake.answers.list = "error";
      fake.answers.stats = "error";
      await at("/events", "events-error", false, [
        "Couldn't load events.",
        "Couldn't load the chart.",
      ]);
      reset();
      await at(`/events?event=evt_${"0".repeat(26)}`, "events-gone");

      note("\n### Long data");
      fake.events = long;
      await at(`/events?event=${long.ids.longApp}`, "events-long-id");
      await at(`/events?event=${long.ids.bigPayload}`, "events-1mb-payload");
      reset();

      note("\n### Keyboard");
      {
        await visit(page, `${fake.base}/events`);
        const step = async (what: string) => {
          await page.waitForTimeout(250);
          note(`  ${what} → focus ${await focused(page)}`);
        };
        await page
          .getByRole("group", { name: "Status" })
          .getByRole("button", { name: "Failed" })
          .focus();
        await step("the Failed chip");
        await page.keyboard.press("Enter");
        await step("Enter");
        await page.keyboard.press("Enter");
        await step("Enter again, released");
        for (let i = 0; i < 4; i++) {
          await page.keyboard.press("Tab");
          await step("Tab");
          if ((await focused(page)).startsWith("option")) break;
        }
        await page.keyboard.press("ArrowDown");
        await step("↓");
        await page.keyboard.press("ArrowDown");
        await step("↓");
        await page.keyboard.press("ArrowUp");
        await step("↑");
        const detail = page.locator("main section h2").first();
        note(`  detail after 150 ms: ${(await detail.textContent()) ?? ""}`);
        await page
          .getByRole("button", { name: /^Show only events that involve / })
          .first()
          .focus();
        await step("the detail's app filter button");
        await page.keyboard.press("Enter");
        await step("Enter");
        note(`  URL ${page.url().replace(fake.base, "")}`);
        await page
          .getByRole("button", { name: /^Remove filter: app / })
          .focus();
        await step("the app chip");
        await page.keyboard.press("Enter");
        await step("Enter, chip removed");
        note(`  URL ${page.url().replace(fake.base, "")}`);
      }

      bad += await replayShots(page, context, fake, board, now, theme);
      reset();

      note("\n### Overview panels");
      await at("/", "overview-event-stream-all", true);
      await sideBySide(
        context,
        `overview-event-stream-vs-artboard-${theme}`,
        [
          `Build, ${theme}`,
          join(out, `overview-event-stream-all-${theme}.png`),
        ],
        ["Artboard (dark only)", art("overview")],
      );
      const stream = page.getByRole("region", { name: "Event stream" });
      // The bottom row shares the columns of the row above (spec §8): the
      // Event stream under Live wiring, and Rules under the app panel.
      if (theme === "dark") {
        const edges = async (name: string) => {
          const b = await page
            .getByRole("region", { name, exact: true })
            .boundingBox();
          return b === null ? undefined : [b.x, b.width];
        };
        const pairs = [
          ["Event stream", "Live wiring"],
          ["Rules", "crm"],
        ] as const;
        for (const [below, above] of pairs) {
          const [b, a] = [await edges(below), await edges(above)];
          const ok =
            b !== undefined &&
            a !== undefined &&
            Math.abs((b[0] ?? 0) - (a[0] ?? 0)) <= 1 &&
            Math.abs((b[1] ?? 0) - (a[1] ?? 0)) <= 1;
          if (!ok) bad++;
          note(
            `  ${below} under ${above}: x ${String(b?.[0])} / ${String(a?.[0])}, width ${String(b?.[1])} / ${String(a?.[1])}${ok ? "" : " ✗"}`,
          );
        }
      }
      await stream.getByRole("button", { name: "Problems" }).click();
      await page.waitForTimeout(400);
      await shot(page, `overview-event-stream-problems-${theme}`, "full");
      bad += await axe(page, `overview problems ${theme}`);
      await stream.getByRole("button", { name: "All" }).click();
      await stream.getByRole("button", { name: "Pause" }).click();
      fake.activity(
        Array.from({ length: 5 }, (_, i) =>
          streamedEvent(Date.now() + i, 6_000 + i),
        ),
      );
      await page.waitForTimeout(400);
      await shot(page, `overview-event-stream-paused-${theme}`, "full");
      bad += await axe(page, `overview paused ${theme}`);
      fake.events = board;
      fake.apps = brokenContract(now);
      // A failing contract ranks first, so budget is the panel's pick.
      await at("/", "overview-contract", true, [
        "✕ Contract v3.1.0 has 4 breaking changes",
      ]);
      fake.apps = eightApps(now);
      fake.events = noEvents(now);
      await at("/", "overview-event-stream-empty", true);
      fake.apps = sixtyApps(now);
      fake.events = board;
      await at("/", "overview-live-events", true);
      await sideBySide(
        context,
        `overview-live-events-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `overview-live-events-${theme}.png`)],
        ["Artboard (dark only)", art("overview-56-apps")],
      );
      fake.events = noEvents(now);
      await at("/", "overview-live-events-empty", true);
      await context.close();
    }

    note(
      "\n## Smoothness: 50 events a second for 60 s live, then 30 s paused (ADR-0015 §13)",
    );
    fake.apps = eightApps(now);
    fake.events = board;
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      colorScheme: "dark",
    });
    const r = await smoothness(context, fake, {
      seconds: 60,
      rate: 50,
      pausedSeconds: 30,
    });
    await context.close();
    const longest = Math.round(Math.max(0, ...r.longTasks));
    note(`  events sent: ${String(r.sent)}`);
    note(
      `  long tasks while loading, before the stream: ${r.loadLongTasks.map((d) => `${String(Math.round(d))} ms`).join(", ") || "none"}`,
    );
    note(
      `  long tasks: ${String(r.longTasks.length)}, longest ${String(longest)} ms (limit ${String(LIMITS.longTaskMs)})`,
    );
    note(
      `  row elements every 5 s: ${r.rows.join(", ")} (limit ${String(LIMITS.rows)})`,
    );
    note(`  heap every 5 s, MB: ${r.heapMB.join(", ")}`);
    note(`  paused, row elements every 5 s: ${r.pausedRows.join(", ")}`);
    note(`  paused, heap every 5 s, MB: ${r.pausedHeapMB.join(", ")}`);
    note(`  paused, the button reads "${r.pausedButton}"`);
    const failed = verdict(r);
    note(`  ${failed.length === 0 ? "smooth" : `✗ ${failed.join("; ")}`}`);
    bad += failed.length;
  } finally {
    await fake.stop();
  }
  return bad;
}

/** A detail's delivery without its bodies: the list's row of it. */
function summaryOf(d: DeliveryDetail): DeliverySummary {
  const s: Partial<DeliveryDetail> = { ...d };
  delete s.input;
  delete s.problems;
  delete s.calls;
  return s as DeliverySummary;
}

/** A delivery whose rule's map failed: nothing was sent. */
function mapFailed(d: DeliveryDetail): DeliveryDetail {
  const out: DeliveryDetail = {
    ...d,
    reason: "mapping_error",
    attempts: 0,
    last: null,
    calls: [],
    problems: [
      { code: "type", at: "/map/amount", message: "amount must be a number" },
    ],
  };
  delete out.input;
  return out;
}

/** A rule id of 63 characters (spec §12.9). */
const LONG_RULE = `invoice-to-budget-for-the-quarterly-planning-offsite-${"x".repeat(10)}`;

/**
 * Replay on the Events page and the Overview's Event stream, on the fake
 * hub (BORG-405 spec §12.11): every state beside events.png and
 * overview.png, axe on each, and the keyboard log in the dark theme.
 */
async function replayShots(
  page: Page,
  context: BrowserContext,
  fake: FakeHub,
  board: ReturnType<typeof boardEvents>,
  now: number,
  theme: (typeof themes)[number],
): Promise<number> {
  let bad = 0;
  const failedId = board.ids.failed;
  const first = board.events.find((e) => e.id === failedId)?.deliveries[0];
  if (first === undefined) throw new Error("the board has no failed call");
  const { call, rule } = first;
  const active = eightApps(now).rules;
  /** Revision 3, with the failed call's rule as it was before its fix. */
  const before: RuleSet = {
    ...active,
    revision: 3,
    rules: active.rules.map((r) =>
      r.rule === rule ? { ...r, digest: `sha256:${"0".repeat(64)}` } : r,
    ),
  };
  /** The board again, with the failed call edited. */
  const fresh = (edit?: (d: DeliveryDetail) => DeliveryDetail) => {
    fake.apps = eightApps(now);
    fake.replay = noReplays();
    fake.answers = { list: "fixture", detail: "fixture", stats: "fixture" };
    const events = structuredClone(board);
    const detail = events.details[failedId];
    if (edit && detail) {
      const deliveries = detail.deliveries.map((d) =>
        d.call === call ? edit(d) : d,
      );
      events.details[failedId] = { ...detail, deliveries };
      events.events = events.events.map((e) =>
        e.id === failedId ? { ...e, deliveries: deliveries.map(summaryOf) } : e,
      );
    }
    fake.events = events;
  };
  const detailPath = `/events?event=${failedId}`;
  const name = (n: string) => `events-replay-${n}-${theme}`;
  const snap = async (n: string) => {
    await page.waitForTimeout(300);
    await shot(page, name(n));
    bad += await axe(page, `replay ${n} ${theme}`);
  };
  const open = async (path = detailPath) => {
    await visit(page, `${fake.base}${path}`);
  };
  const button = (n: string | RegExp) =>
    page.getByRole("button", { name: n, exact: typeof n === "string" });
  const said = async () =>
    (await page.locator('[role="status"].sr-only').allTextContents())
      .filter((t) => t !== "")
      .join(" | ");

  note("\n### Replay in the detail (§12.3, §12.4)");
  fresh();
  await open();
  await button("Replay now").waitFor();
  await snap("board");
  fresh();
  fake.replay.revisions[3] = before;
  await open();
  await page.getByRole("radio", { name: "As it ran" }).waitFor();
  await snap("run-with-as-it-ran");
  await page.getByText("Current rule", { exact: true }).click();
  await snap("run-with-current");

  fresh(mapFailed);
  await open();
  await page.getByText(/hasn't changed since, so a replay/).waitFor();
  await snap("map-unchanged");
  fresh(mapFailed);
  fake.apps = {
    ...fake.apps,
    rules: { ...active, rules: active.rules.filter((r) => r.rule !== rule) },
  };
  await open();
  await page.getByText(/isn't active any more, so there's nothing/).waitFor();
  await snap("map-inactive");
  fresh(mapFailed);
  fake.replay.revisions[3] = before;
  await open();
  await button("Replay with the current rule").waitFor();
  await snap("map-changed");

  fresh();
  fake.replay.start = "loading";
  await open();
  await button("Replay now").click();
  await page.getByText("Replaying…").first().waitFor();
  await snap("sending");

  fresh();
  await open();
  await button("Replay now").click();
  await page.getByText(/^Replay started by you at/).waitFor();
  note(`  after Replay now, the announcer says "${await said()}"`);
  await snap("started");

  for (const code of [
    "no_input",
    "rule_not_active",
    "rule_not_matching",
    "map_failed",
    "changed",
  ] as const) {
    fresh();
    fake.replay.skips[call] = {
      code,
      ...(code === "map_failed" && {
        problems: [
          {
            code: "type",
            at: "/map/total",
            message: "total must be a number",
          },
        ],
      }),
    };
    await open();
    await button("Replay now").click();
    await page
      .getByText(/wasn't replayed:/)
      .first()
      .waitFor();
    await snap(`skip-${code}`);
  }

  fresh();
  fake.replay.start = {
    status: 409,
    code: "nothing_to_replay",
    title: "Nothing to replay.",
  };
  await open();
  await button("Replay now").click();
  await page.getByText(/^Nothing to replay: its calls were/).waitFor();
  await snap("nothing");
  fresh();
  fake.replay.start = {
    status: 409,
    code: "rules_changed",
    title: "The rules changed.",
  };
  await open();
  await button("Replay now").click();
  await page.getByText(/^The rules changed while this started/).waitFor();
  await snap("rules-changed");
  fresh();
  fake.replay.start = {
    status: 503,
    code: "unavailable",
    title: "The store is not answering.",
  };
  await open();
  await button("Replay now").click();
  await page.getByText("Couldn't start the replay.").waitFor();
  await snap("error");

  note("\n### The timeline after a replay (§12.4)");
  fresh();
  fake.apps = {
    ...fake.apps,
    apps: fake.apps.apps.map((a) =>
      a.app === "budget"
        ? {
            ...a,
            presence: {
              status: "offline" as const,
              lastSeenAt: new Date(now - 4 * 60_000).toISOString(),
            },
          }
        : a,
    ),
  };
  await open();
  await button("Replay now").click();
  await page.getByText(/queued · started by you/).waitFor();
  await snap("queued");
  fresh();
  await open();
  await button("Replay now").click();
  await page.getByText(/^Replay started by you at/).waitFor();
  await snap("replaying");
  fake.settle(call, "retrying");
  await page
    .getByText(/retry 2 of 5/)
    .first()
    .waitFor();
  await snap("retrying");
  fresh();
  await open();
  await button("Replay now").click();
  await page.getByText(/^Replay started by you at/).waitFor();
  fake.settle(call, "sending");
  await page.getByText("sending · attempt 1 of 5").waitFor();
  fake.settle(call, "delivered");
  await page.getByText("Replayed by you", { exact: true }).waitFor();
  await page.getByText("✓ 200 OK in 64 ms", { exact: true }).waitFor();
  await snap("delivered");
  fresh();
  await open();
  await button("Replay now").click();
  await page.getByText(/^Replay started by you at/).waitFor();
  fake.settle(call, "failed");
  await page.getByText("Replay failed", { exact: true }).waitFor();
  note(`  after it failed again, the announcer says "${await said()}"`);
  await snap("failed-again");

  fresh();
  fake.replay.revisions[3] = before;
  await open();
  await page.getByText("Current rule", { exact: true }).click();
  await button("Replay now").click();
  await page.getByText(/^Replay started by you at/).waitFor();
  fake.settle(call, "delivered");
  await page.getByText(/^Mapped again by revision/).waitFor();
  await page.getByText(/^Mapped again by revision/).scrollIntoViewIfNeeded();
  await snap("input-sent-current");
  await page
    .getByText(/^Replayed by you at .* · with the current rule$/)
    .scrollIntoViewIfNeeded();
  await snap("attempts-divider");

  fresh((d) => ({ ...d, rule: LONG_RULE }));
  fake.replay.skips[call] = { code: "rule_not_matching" };
  await open();
  await button("Replay now").click();
  await page
    .getByText(/wasn't replayed:/)
    .first()
    .waitFor();
  await snap("long-rule");

  note("\n### The batch (§12.6)");
  fresh();
  fake.replay.revisions[3] = before;
  fake.replay.skips[call] = { code: "rule_not_active" };
  await open("/events?status=failed");
  await button("Replay failed calls…").waitFor();
  await snap("bar");
  await button("Replay failed calls…").click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await snap("dialog");
  await dialog.getByText("Current rules", { exact: true }).click();
  await page.waitForTimeout(300);
  await snap("dialog-current");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  fake.replay.skips = {};
  fake.replay.plan = {
    status: 422,
    code: "replay_too_large",
    title: "Too many calls to replay.",
  };
  await button("Replay failed calls…").click();
  await page.getByText(/^More than 1,000 failed calls match\./).waitFor();
  await snap("too-large");
  fresh();
  await open("/events?status=failed");
  await button("Replay failed calls…").click();
  await page.getByRole("dialog").waitFor();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Replay \d+ calls?$/ })
    .click();
  await page.getByText(/^Replaying \d+ calls?/).waitFor();
  await snap("progress-running");
  const replayed = fake.events.events.flatMap((e) =>
    e.deliveries.filter((d) => d.replay !== null).map((d) => d.call),
  );
  replayed.forEach((c, i) => {
    fake.settle(c, i === 0 ? "failed" : "delivered");
  });
  await page
    .getByText(/^Replayed \d+ calls?/)
    .first()
    .waitFor({ timeout: 10_000 });
  note(`  after the batch settled, the announcer says "${await said()}"`);
  await snap("progress-settled");

  note("\n### The Overview's Event stream (§12.7)");
  const stream = page.getByRole("region", { name: "Event stream" });
  const replayLine = stream.getByRole("button", {
    name: /^Replay invoicer\.invoice\.created to budget\.add_row$/,
  });
  const overview = async (n: string) => {
    await page.waitForTimeout(300);
    await shot(page, `overview-replay-${n}-${theme}`, "full");
    bad += await axe(page, `overview replay ${n} ${theme}`);
  };
  fresh();
  await open("/");
  await replayLine.first().waitFor();
  await overview("button");
  await sideBySide(
    context,
    `overview-replay-vs-artboard-${theme}`,
    [`Build, ${theme}`, join(out, `overview-replay-button-${theme}.png`)],
    [
      "Artboard (dark only)",
      join(root, "design/artboards/dashboard/overview.png"),
    ],
  );
  fake.replay.start = "loading";
  await replayLine.first().click();
  await stream.getByText("Replaying…").waitFor();
  await overview("sending");
  fresh();
  fake.replay.start = {
    status: 503,
    code: "unavailable",
    title: "The store is not answering.",
  };
  await open("/");
  await replayLine.first().click();
  await stream.getByRole("button", { name: /^Retry: Replay / }).waitFor();
  note(`  after a failed Replay, the announcer says "${await said()}"`);
  await overview("retry");
  fresh();
  await open("/");
  await stream.getByRole("button", { name: "Problems" }).click();
  await replayLine.first().waitFor();
  await replayLine.first().click();
  await page.waitForTimeout(300);
  note(
    `  after the line's Replay: focus ${await focused(page)}; the announcer says "${await said()}"`,
  );
  const target = fake.events.events
    .flatMap((e) => e.deliveries)
    .find((d) => d.replay !== null);
  if (target) fake.settle(target.call, "delivered");
  await stream.getByText("✓ replayed", { exact: true }).first().waitFor();
  await overview("replayed-problems");

  if (theme === "dark") {
    note("\n### Keyboard: replay (§12.8)");
    const step = async (what: string) => {
      await page.waitForTimeout(300);
      const words = await said();
      note(
        `  ${what} → focus ${await focused(page)}${words === "" ? "" : `; the announcer says "${words}"`}`,
      );
    };
    fresh();
    fake.replay.revisions[3] = before;
    await open("/events");
    const failedOption = page
      .getByRole("listbox", { name: "Events" })
      .getByRole("option", { name: /invoicer\.invoice\.created/ })
      .first();
    await failedOption.click();
    await step("select the failed event");
    await page.getByRole("radio", { name: "As it ran" }).focus();
    await step("Run with");
    await page.keyboard.press("ArrowRight");
    await step("→");
    await page.keyboard.press("Tab");
    await step("Tab");
    await page.keyboard.press("Enter");
    await page.getByText(/^Replay started by you at/).waitFor();
    await step("Enter");
    fresh();
    await open("/events");
    await page
      .getByRole("group", { name: "Status" })
      .getByRole("button", { name: "Failed" })
      .focus();
    await step("the Failed chip");
    await page.keyboard.press("Enter");
    await step("Enter");
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      if ((await focused(page)).includes("Replay failed calls…")) break;
    }
    await step("Tab to the bar");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await step("Enter");
    await page.keyboard.press("Tab");
    await step("Tab");
    await page.keyboard.press("Tab");
    await step("Tab");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await step("Enter on Cancel");
    note(`  requests: ${fake.replay.sent.join("; ")}`);
  }
  return bad;
}

/**
 * The Audit page on the fake hub (BORG-411 spec §13): the board beside
 * audit-log.png, each action with Details open, the filter row, every §8
 * state, the webhook's states, long and odd data, 760px wide, and the
 * keyboard walkthrough, in both themes, with axe on each screenshot.
 */
async function auditPages(browser: Browser): Promise<number> {
  let bad = 0;
  const now = Date.now();
  const board = boardAudit(now);
  const hooks = webhooks(now);
  const fake = new FakeHub(eightApps(now), noEvents(now));
  fake.replay.replays = auditReplays(now);
  await fake.start();
  const serveAudit = (fixture: AuditFixture, webhook = WEBHOOK_OFF) => {
    // A copy, so a PUT in one step doesn't leak into the next.
    fake.audit = { ...fixture, webhook: { ...webhook } };
    fake.auditAnswers = {
      list: "fixture",
      stats: "fixture",
      webhook: "fixture",
    };
  };
  try {
    for (const theme of themes) {
      note(`\n## Audit, ${theme}`);
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        colorScheme: theme,
        // Entries rise in on the first load; screenshots want them settled.
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const open = async (path: string, waitFor?: string) => {
        await visit(page, `${fake.base}${path}`);
        if (waitFor !== undefined)
          await page.getByText(waitFor).first().waitFor({ timeout: 5_000 });
      };
      const check = async (name: string) => {
        bad += await axe(page, `${name} ${theme}`);
      };
      const at = async (path: string, name: string, waitFor?: string) => {
        await open(path, waitFor);
        await shot(page, `${name}-${theme}`);
        await check(name);
      };
      const entry = (text: string | RegExp) =>
        page.getByRole("listitem").filter({ hasText: text });
      const webhookCard = page.locator('[aria-labelledby="audit-webhook"]');
      const BOARD_READY = "published contract v3.1.0";

      note("\n### The board");
      serveAudit(board);
      await open("/audit", BOARD_READY);
      await entry(BOARD_READY).getByRole("button", { name: "Details" }).click();
      await shot(page, `audit-board-${theme}`);
      await check("audit-board");
      await sideBySide(
        context,
        `audit-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `audit-board-${theme}.png`)],
        [
          "Artboard (dark only)",
          join(root, "design/artboards/dashboard/audit-log.png"),
        ],
      );
      await page.getByRole("button", { name: "Hide details" }).click();

      note("\n### Each action, with Details open");
      for (const e of board.entries) {
        const rows = page.locator("li", {
          has: page.locator(`time[datetime="${e.at}"]`),
        });
        // Pairing and its first contract share a time: the pairing is on top.
        const row =
          e.action === "contract.published" && e.app === "scanner"
            ? rows.nth(1)
            : rows.first();
        await row.getByRole("button", { name: "Details" }).click();
        await page.waitForTimeout(50);
        await shotOf(row, `audit-entry-${String(e.seq)}-${e.action}-${theme}`);
        await check(`audit-entry-${String(e.seq)} ${e.action}`);
        await row.getByRole("button", { name: "Hide details" }).click();
      }

      note("\n### replay.started and its result (§3.14)");
      serveAudit(replayAudit(now));
      await open("/audit", "replayed");
      const replayRows = page
        .getByRole("listitem")
        .filter({ hasText: /Operator replayed/ });
      const replayNames = [
        "failed-again",
        "delivered",
        "three-actions-current-mixed",
        "running",
      ];
      for (const [i, n] of replayNames.entries()) {
        const row = replayRows.nth(i);
        await row.getByRole("button", { name: "Details" }).click();
        await row
          .getByText(/delivered|failed again|running/)
          .first()
          .waitFor();
        await shotOf(row, `audit-replay-${n}-${theme}`);
        await check(`audit-replay-${n}`);
        await row.getByRole("button", { name: "Hide details" }).click();
      }
      for (const [read, n, text] of [
        ["loading", "loading", "checking…"],
        ["error", "couldnt-load", "couldn't load"],
      ] as const) {
        fake.replay.read = read;
        await open("/audit", "replayed");
        const row = replayRows.first();
        await row.getByRole("button", { name: "Details" }).click();
        await row.getByText(text).waitFor({ timeout: 5_000 });
        await shotOf(row, `audit-replay-${n}-${theme}`);
        await check(`audit-replay-${n}`);
      }
      fake.replay.read = "fixture";
      serveAudit(board);

      note("\n### Filters from the URL");
      await at(
        "/audit?actor=operator&kind=rule&app=shop",
        "audit-filtered",
        "Clear filters",
      );

      note("\n### States");
      await at(
        "/audit?q=nothing-like-this",
        "audit-no-match",
        'No changes match "nothing-like-this".',
      );
      await open("/audit", BOARD_READY);
      await page
        .getByText("That's every entry since the log began.")
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await shot(page, `audit-end-${theme}`);
      await check("audit-end");
      serveAudit(emptyAudit());
      await at("/audit", "audit-empty", "No changes yet");
      serveAudit(board);
      fake.auditAnswers = {
        list: "loading",
        stats: "loading",
        webhook: "fixture",
      };
      await visit(page, `${fake.base}/audit`);
      await page.waitForTimeout(500);
      await shot(page, `audit-loading-${theme}`);
      await check("audit-loading");
      fake.auditAnswers = { list: "error", stats: "error", webhook: "fixture" };
      await at("/audit", "audit-error", "Couldn't load the audit log.");

      note("\n### The webhook");
      serveAudit(board);
      await open("/audit", BOARD_READY);
      await shotOf(webhookCard, `audit-webhook-off-${theme}`);
      await page
        .getByRole("switch", { name: "Stream audit entries to a webhook" })
        .click();
      await page.getByLabel("Endpoint").waitFor();
      note(`  switch on, first time → focus ${await focused(page)}`);
      await shotOf(webhookCard, `audit-webhook-first-time-${theme}`);
      await check("audit-webhook-first-time");
      await page.getByLabel("Endpoint").fill("logs.acme.io");
      await page.getByRole("button", { name: "Start streaming" }).click();
      await page
        .getByText("Enter a full address that starts with https://.")
        .waitFor();
      await shotOf(webhookCard, `audit-webhook-invalid-${theme}`);
      await check("audit-webhook-invalid");
      for (const [name, hook] of Object.entries(hooks)) {
        if (name === "off") continue;
        serveAudit(board, hook);
        await open("/audit", BOARD_READY);
        await page.waitForTimeout(200);
        await shotOf(webhookCard, `audit-webhook-${name}-${theme}`);
        await check(`audit-webhook-${name}`);
      }
      serveAudit(board, hooks["failing-http-status"]);
      await at("/audit", "audit-webhook-failing-page", BOARD_READY);

      note("\n### Links to local hubs (§3.5, §3.15 to §3.17)");
      serveAudit(linkAudit(now));
      await open("/audit", "unlinked its local hub");
      for (const b of await page.getByRole("button", { name: "Details" }).all())
        await b.click();
      await page.waitForTimeout(100);
      await shot(page, `audit-links-${theme}`, "full");
      await check("audit-links");

      note("\n### Long and odd data");
      serveAudit(longAudit(now));
      await open("/audit", LONG_AUDIT_APP);
      for (const b of await page.getByRole("button", { name: "Details" }).all())
        await b.click();
      await page.waitForTimeout(100);
      await shot(page, `audit-long-${theme}`, "full");
      await check("audit-long");
      await page.getByRole("button", { name: /^Show all/ }).click();
      await shot(page, `audit-long-show-all-${theme}`, "full");
      await check("audit-long-show-all");
      await shotOf(entry("can't be read"), `audit-unreadable-${theme}`);
      await check("audit-unreadable");

      note("\n### 760px wide");
      serveAudit(board);
      await page.setViewportSize({ width: 760, height: HEIGHT });
      await open("/audit", BOARD_READY);
      await shot(page, `audit-760-${theme}`);
      await check("audit-760");
      await shot(page, `audit-760-full-${theme}`, "full");
      await check("audit-760-full");
      await page.setViewportSize({ width: WIDTH, height: HEIGHT });

      note("\n### Keyboard walkthrough");
      serveAudit(board);
      await open("/audit", BOARD_READY);
      const tabTo = async (what: string, name: RegExp) => {
        for (let i = 0; i < 80; i++) {
          await page.keyboard.press("Tab");
          const at = await focused(page);
          note(`  Tab → ${at}`);
          if (name.test(at)) return;
        }
        throw new Error(`Tab never reached ${what}`);
      };
      const press = async (key: string, what: string) => {
        await page.keyboard.press(key);
        await page.waitForTimeout(350);
        note(
          `  ${key} on ${what} → focus ${await focused(page)}, URL ${page.url().replace(fake.base, "")}`,
        );
      };
      await page.getByRole("searchbox").focus();
      note(`  search → focus ${await focused(page)}`);
      await page.keyboard.type("budget");
      await page.waitForTimeout(400);
      note(`  typed "budget" → URL ${page.url().replace(fake.base, "")}`);
      await press("Escape", "the search box");
      await tabTo("the switch", /^switch/);
      await press("Space", "the switch");
      await tabTo("a chip", /^button "People"/);
      await press("Enter", "People");
      await tabTo("a tag", /^button "Show only \w+ changes"/);
      await press("Enter", "the tag");
      await tabTo("Details", /^button "Details"/);
      await press("Enter", "Details");
      await tabTo("an app button", /^button "Show only changes that involve/);
      await press("Enter", "the app button");
      await shot(page, `audit-keyboard-${theme}`);
      await check("audit-keyboard");
      await tabTo("the filter chip's ×", /^'?button "Remove filter:/);
      await press("Enter", "the filter chip's ×");

      note(
        `  page errors: ${errors.length === 0 ? "none" : errors.join("; ")}`,
      );
      bad += errors.length;
      await context.close();
    }
  } finally {
    await fake.stop();
  }
  return bad;
}

/** The Contracts page's screenshots are 1440×980 (contracts spec §13). */
const CONTRACTS_HEIGHT = 980;

/**
 * The Contracts page on a real hub seeded through the API (ADR-0023 §11):
 * the screenshots, axe and the keyboard log of contracts spec §13. Only
 * the one failed pin, the loading and failure states, and an empty hub are
 * answered by page.route, as nothing else makes them.
 */
async function contractsPages(browser: Browser): Promise<number> {
  let bad = 0;
  const dir = mkdtempSync(join(tmpdir(), "koopla-contracts-"));
  const hub = new Hub(await freePort(), join(dir, "hub.db"));
  await hub.start();
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await hub.api(method, path, body);
    if (res.status >= 300)
      throw new Error(
        `${method} ${path}: ${String(res.status)} ${await res.text()}`,
      );
  };
  try {
    for (const m of BEFORE_RULES) await send("POST", "/api/v1/manifests", m);
    await send("PUT", "/api/v1/rules", {
      commit: "main@4f2a91c",
      rules: CONTRACT_RULES,
    });
    for (const m of AFTER_RULES) await send("POST", "/api/v1/manifests", m);

    for (const theme of themes) {
      note(`\n## Contracts, ${theme}`);
      const { context, page } = await signedIn(browser, hub, theme);
      await page.setViewportSize({ width: WIDTH, height: CONTRACTS_HEIGHT });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const ready = async (path: string) => {
        await visit(page, `${hub.base}${path}`);
        await page
          .locator('[aria-busy="true"]')
          .first()
          .waitFor({ state: "detached", timeout: 5_000 })
          .catch(() => undefined);
        await page.waitForTimeout(200);
      };
      const at = async (name: string) => {
        // Let colour transitions (200 ms) finish before measuring.
        await page.waitForTimeout(300);
        await shot(page, `${name}-${theme}`);
        bad += await axe(page, `${name} ${theme}`);
      };
      const diff = (name: string | RegExp) => page.getByRole("table", { name });

      note("\n### The board: Budget, add_row, v3.0.2 → v3.1.0");
      await ready("/contracts/budget");
      await diff("add_row input, v3.0.2 compared with v3.1.0").waitFor();
      await at("contracts-board");
      await sideBySide(
        context,
        `contracts-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `contracts-board-${theme}.png`)],
        [
          "Artboard (dark only)",
          join(root, "design/artboards/dashboard/contracts.png"),
        ],
      );

      note("\n### Pinned to v3.0.2, then undone");
      await page.getByRole("button", { name: "Pin rules to v3.0.2" }).click();
      const undo = page.getByRole("button", {
        name: "✓ Pinned to v3.0.2 · undo",
      });
      await undo.waitFor();
      await page.getByText("pinned to v3.0.2 · running").first().waitFor();
      await at("contracts-pinned");
      await undo.click();
      await page.getByRole("button", { name: "Pin rules to v3.0.2" }).waitFor();

      note("\n### Compared with v2.9.0");
      await ready("/contracts/budget?from=2.9.0");
      await diff("add_row input, v2.9.0 compared with v3.1.0").waitFor();
      await at("contracts-from-2.9.0");

      note("\n### The manifest");
      await page.getByRole("button", { name: "Open manifest →" }).click();
      await page
        .getByRole("dialog")
        .getByText(/"add_row"/)
        .waitFor();
      await at("contracts-manifest");
      await page.keyboard.press("Escape");

      note("\n### ledger: 40 changes");
      await ready("/contracts/ledger");
      await diff(/compared with v2\.0\.0$/).waitFor();
      await at("contracts-ledger");
      await page.getByRole("tab", { name: /^post_entry/ }).click();
      await diff("post_entry input, v1.0.0 compared with v2.0.0").waitFor();
      await shotOf(
        diff("post_entry input, v1.0.0 compared with v2.0.0"),
        `contracts-ledger-folds-${theme}`,
      );
      await page.getByRole("button", { name: "Breaking only" }).click();
      await page.getByText(/^Showing 12 breaking changes/).waitFor();
      await at("contracts-ledger-breaking-only");
      await page.getByRole("button", { name: "Breaking only" }).click();
      await page.getByRole("button", { name: /^\d+ safe changes$/ }).click();
      await at("contracts-ledger-safe-open");

      note("\n### One of three pins fails with rule_incompatible");
      await page.route(
        "**/api/v1/rules/invoice-to-ledger/pins/ledger",
        (route) =>
          route.fulfill({
            status: 422,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://koopla.dev/docs/errors/rule-incompatible",
              title: "The rule doesn't fit that version",
              status: 422,
              code: "rule_incompatible",
              problems: [
                {
                  code: "type_mismatch",
                  at: "/map/f1",
                  message:
                    "close_period's f1 takes a number; $.amount gives a string",
                },
              ],
            }),
          }),
      );
      await page.getByRole("button", { name: "Pin rules to v1.0.0" }).click();
      await page
        .getByRole("button", { name: "✓ Pinned 2 of 3 rules to v1.0.0 · undo" })
        .waitFor();
      await page
        .getByRole("link", { name: "Open the rule →" })
        .scrollIntoViewIfNeeded();
      await at("contracts-pin-partial");
      await page
        .getByRole("button", { name: "✓ Pinned 2 of 3 rules to v1.0.0 · undo" })
        .click();
      await page.getByRole("button", { name: /^Pin .*v1\.0\.0$/ }).waitFor();
      await page.unroute("**/api/v1/rules/invoice-to-ledger/pins/ledger");

      note("\n### The other statuses");
      await ready("/contracts/shop");
      await at("contracts-breaking-nothing-paused");
      await ready("/contracts/invoicer");
      await at("contracts-passing-safe");
      await page.getByRole("button", { name: /^Show \d+ unchanged$/ }).click();
      await page.getByRole("tab", { name: /^void_invoice/ }).click();
      await at("contracts-unchanged-group");
      await ready("/contracts/notes");
      await at("contracts-first");
      await ready(`/contracts/${LONG_CONTRACT_APP}`);
      await at("contracts-long-id-and-version");
      await ready("/contracts/warehouse");
      await page
        .getByText(/inlining/i)
        .first()
        .waitFor({ timeout: 5_000 })
        .catch(() => undefined);
      await at("contracts-past-budget");
      await ready("/contracts/old-crm");
      await at("contracts-not-found");

      note("\n### Loading, no apps, apps failed, comparison failed");
      await page.route("**/api/v1/apps", () => undefined);
      await page.goto(`${hub.base}/contracts/budget`);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.waitForTimeout(500);
      await at("contracts-loading");
      await page.unroute("**/api/v1/apps");
      await page.route("**/api/v1/apps", (route) =>
        route.fulfill({ json: { apps: [] } }),
      );
      await ready("/contracts");
      await at("contracts-no-apps");
      await page.unroute("**/api/v1/apps");
      await page.route("**/api/v1/apps", (route) =>
        route.fulfill(problem(503, "The hub is starting.")),
      );
      await page.goto(`${hub.base}/contracts`);
      await page
        .getByRole("heading", { name: "Couldn't load contracts." })
        .waitFor({ timeout: 10_000 });
      await at("contracts-apps-failed");
      await page.unroute("**/api/v1/apps");
      await page.route("**/api/v1/apps/budget/compare?*", (route) =>
        route.fulfill(problem(503, "The hub is starting.")),
      );
      await page.goto(`${hub.base}/contracts/budget`);
      await page
        .getByText("Couldn't compare v3.0.2 with v3.1.0.")
        .waitFor({ timeout: 10_000 });
      await at("contracts-comparison-failed");
      await page.unroute("**/api/v1/apps/budget/compare?*");

      note("\n### At 760 px");
      await page.setViewportSize({ width: 760, height: CONTRACTS_HEIGHT });
      await ready("/contracts/ledger");
      await diff(/compared with v2\.0\.0$/).waitFor();
      await at("contracts-760");
      await shot(page, `contracts-760-full-${theme}`, "full");
      await page.setViewportSize({ width: WIDTH, height: CONTRACTS_HEIGHT });

      if (theme === "dark") await contractsKeyboard(page, hub);
      if (errors.length > 0) {
        bad += errors.length;
        note(`  page errors: ${errors.join("; ")}`);
      }
      await context.close();
    }
  } finally {
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  }
  return bad;
}

/** The live region's words now. */
const said = async (page: Page) =>
  (await page.locator('main [role="status"]').last().textContent()) ?? "";

/** Presses key until focus is on what matches, at most 40 times. */
async function tabTo(page: Page, matches: RegExp, key = "Tab") {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press(key);
    if (matches.test(await focused(page))) return;
  }
  throw new Error(`Tab never reached ${String(matches)}`);
}

/** The keyboard log of contracts spec §13, on ledger then Budget. */
async function contractsKeyboard(page: Page, hub: Hub) {
  note("\n### Keyboard walkthrough");
  const step = async (what: string) => {
    await page.waitForTimeout(250);
    const words = await said(page);
    note(
      `  ${what} → ${await focused(page)}${words === "" ? "" : `; said "${words}"`}`,
    );
  };
  await visit(page, `${hub.base}/contracts/ledger`);
  await tabTo(page, /^option/);
  await step("Tab into the list");
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(200);
  await step(`↑ to Budget (url ${page.url().replace(hub.base, "")})`);
  await page.getByRole("table").first().waitFor();
  await tabTo(page, /^radio/);
  await step("Tab to the versions");
  for (let i = 0; i < 3; i++) {
    if ((await focused(page)).includes("v2.9.0")) break;
    await page.keyboard.press("ArrowLeft");
  }
  await step(`← to v2.9.0 (url ${page.url().replace(hub.base, "")})`);
  await tabTo(page, /Breaking only/);
  await page.keyboard.press("Space");
  await step("Breaking only, Space");
  await tabTo(page, /^tab/);
  await step("Tab to the tabs");
  await page.keyboard.press("ArrowRight");
  await step("→");
  await tabTo(page, /^button "(input|output|payload)\./);
  await page.keyboard.press("Enter");
  await step("Enter on a Where button");
  await tabTo(page, /unchanged lines/).then(
    async () => {
      await page.keyboard.press("Enter");
      await step("Enter on a fold row");
    },
    () => {
      note("  (no fold row in this part)");
    },
  );
  await tabTo(page, /^button "Pin/);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^✓ Pinned/ }).waitFor();
  await step("Enter on Pin");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^Pin / }).waitFor();
  await step("Enter on undo");
}

async function main() {
  const only = process.env["ONLY"];
  if (only === "events" || only === "audit") {
    await fakeOnly(only === "events" ? eventsPages : auditPages);
    return;
  }
  if (only === "credentials") {
    await fakeOnly(
      async (browser) =>
        (await credentialsPages(browser)) +
        (await oauthPages(browser)) +
        (await oauthResultPages(browser)),
    );
    return;
  }
  if (only === "contracts") {
    await contractsOnly();
    return;
  }
  if (only === "rules") {
    await rulesOnly();
    return;
  }
  if (process.env["SKIP_BUILD"] === undefined) {
    const build = spawnSync("make", ["build"], { cwd: root, stdio: "inherit" });
    if (build.status !== 0) throw new Error("make build failed");
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const dir = mkdtempSync(join(tmpdir(), "koopla-e2e-"));
  const hub = new Hub(await freePort(), join(dir, "hub.db"));
  await hub.start();
  const fixture = (name: string) =>
    JSON.parse(
      readFileSync(join(root, "spec/fixtures/manifests/valid", name), "utf8"),
    ) as Record<string, unknown>;
  for (const name of [
    "invoicer.json",
    "shop.json",
    "minimal.json",
    "mcp-server.json",
    "forms.json",
  ]) {
    await hub.publish(fixture(name));
  }
  await hub.publish({ ...fixture("minimal.json"), app: LONG_APP });

  // Six tokens, as on the Settings artboard: invoicer is paired twice, as
  // from a second machine, and one token has been used.
  const paired = [];
  for (const name of [
    "invoicer.json",
    "invoicer.json",
    "shop.json",
    "minimal.json",
    "mcp-server.json",
    "forms.json",
  ]) {
    paired.push(await hub.pair(fixture(name)));
  }
  const shopToken = paired[2];
  if (shopToken === undefined) throw new Error("no shop token");
  await hub.api("GET", "/api/v1/call-keys", undefined, shopToken.secret);
  const later = { ...fixture("minimal.json"), app: "field-notes" };

  const browser = await chromium.launch({ executablePath: findChrome() });
  let violations = 0;
  let mismatches = 0;
  const cspErrors: string[] = [];
  try {
    for (const theme of themes) {
      note(`\n## ${theme}`);
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        colorScheme: theme,
      });
      const page = await context.newPage();
      page.on("console", (m) => {
        if (/Content.Security.Policy|Refused to/i.test(m.text()))
          cspErrors.push(m.text());
      });
      page.on("pageerror", (e) => cspErrors.push(e.stack ?? e.message));

      note("\n### Sign-in from a fresh browser");
      await page.goto(`${hub.base}/`);
      await page.getByRole("group", { name: "Hub, signed out" }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const offline = await page.getByText(/Offline/).count();
      if (offline > 0) mismatches++;
      note(
        `  signed out: card "Hub, signed out", "Offline" ${offline === 0 ? "nowhere" : `shown ${String(offline)}× ✗`}`,
      );
      note(`  first load → focus ${await focused(page)}`);
      await shot(page, `sign-in-${theme}`);
      await shot(page, `hub-card-signed-out-${theme}`, {
        x: 0,
        y: 0,
        width: 240,
        height: 120,
      });
      violations += await axe(page, `sign-in ${theme}`);
      await signIn(page, `kpl_op_${"0".repeat(64)}`);
      await page.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
      note(`  wrong token → focus ${await focused(page)}`);
      await shot(page, `sign-in-error-${theme}`);
      violations += await axe(page, `sign-in error ${theme}`);
      // Pasted as copied from the terminal: indented, with a newline.
      await signIn(page, `  ${hub.token}\n`);
      await page.getByRole("group", { name: /online/ }).waitFor();
      await page.waitForTimeout(50);
      note(
        `  operator token → ${page.url().replace(hub.base, "")}, card "${(await page.locator('aside [role="group"]').getAttribute("aria-label")) ?? ""}", focus ${await focused(page)}`,
      );
      // The session outlives the page: a reload opens the dashboard, with
      // focus where a first load leaves it.
      await page.reload();
      await page.getByRole("group", { name: /online/ }).waitFor();
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await shot(page, `overview-${theme}`);
      violations += await axe(page, `overview ${theme}`);
      mismatches += await measure(page, theme);

      // The skip link keeps its padding when focus shows it (spec §6).
      await page.keyboard.press("Tab");
      const padding = await page
        .getByRole("link", { name: "Skip to content" })
        .evaluate((el) => getComputedStyle(el).padding);
      const paddingOk = padding === "8px 12px";
      if (!paddingOk) mismatches++;
      note(`  skip link padding ${theme}: ${padding}${paddingOk ? "" : " ✗"}`);
      await shot(page, `skip-link-focus-${theme}`, {
        x: 0,
        y: 0,
        width: 320,
        height: 160,
      });
      await page.keyboard.press("Shift+Tab");
      await sideBySide(
        context,
        `overview-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `overview-${theme}.png`)],
        [
          "Artboard (dark only)",
          join(root, "design/artboards/dashboard/overview.png"),
        ],
      );

      if (theme === "dark") {
        note("\n### Nav, each item current");
        for (const [path, label] of [
          ["/", "overview"],
          ["/apps", "apps"],
          ["/rules", "rules"],
          ["/events", "events"],
          ["/contracts", "contracts"],
          ["/audit", "audit"],
          ["/settings", "settings"],
          ["/nope", "not-found"],
        ] as const) {
          await page.goto(`${hub.base}${path}`);
          await page.getByRole("heading", { level: 1 }).waitFor();
          await shot(page, `nav-${label}`, {
            x: 0,
            y: 0,
            width: 760,
            height: 520,
          });
        }
        await page.goto(`${hub.base}/`);
        await page.getByRole("heading", { level: 1 }).waitFor();
      }

      violations += await settings(
        page,
        context,
        hub,
        theme,
        later,
        shopToken.secret,
      );
      violations += await ciToken(
        page,
        context,
        hub,
        theme,
        fixture("invoicer.json"),
      );

      note("\n### Palette");
      await page.keyboard.press(paletteKey);
      const input = page.getByRole("combobox");
      await input.waitFor();
      await page.waitForTimeout(300);
      await shot(page, `palette-empty-${theme}`);
      violations += await axe(page, `palette ${theme}`);
      await input.fill("in");
      await page.waitForTimeout(400);
      await shot(page, `palette-typing-${theme}`);
      await input.fill("zzz");
      await page.waitForTimeout(400);
      await shot(page, `palette-no-results-${theme}`);
      await input.fill("quarterly");
      await page.waitForTimeout(400);
      await shot(page, `palette-long-name-${theme}`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      note("\n### Banner");
      await hub.stop();
      await page
        .getByText("Reconnecting to hub.local…")
        .waitFor({ timeout: 10_000 });
      await shot(page, `banner-reconnecting-${theme}`);
      await page
        .locator("p span", { hasText: "Lost connection to hub.local." })
        .waitFor({ timeout: 20_000 });
      await shot(page, `banner-lost-${theme}`);
      violations += await axe(page, `banner lost ${theme}`);
      await hub.start();
      // Retry now reconnects at once, well before the next scheduled try.
      await page.getByRole("button", { name: "Retry now" }).click();
      await page.getByText("Back online.").waitFor({ timeout: 3_000 });
      await shot(page, `banner-restored-${theme}`);
      await page
        .getByText("Back online.")
        .waitFor({ state: "detached", timeout: 10_000 });
      await context.setOffline(true);
      await page.getByText("You're offline.").waitFor({ timeout: 10_000 });
      await shot(page, `banner-offline-${theme}`);
      await context.setOffline(false);
      await page
        .getByRole("group", { name: /online/ })
        .waitFor({ timeout: 20_000 });

      if (theme === "dark") {
        note("\n### Keyboard walkthrough");
        await page.goto(`${hub.base}/`);
        await page.getByRole("heading", { level: 1 }).waitFor();
        for (let i = 0; i < 10; i++) {
          await page.keyboard.press("Tab");
          note(`  Tab → ${await focused(page)}`);
        }
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Shift+Tab");
        note(`  Shift+Tab ×2 → ${await focused(page)}`);
        await page.keyboard.press("Enter");
        await page
          .getByRole("heading", { level: 1, name: "Settings" })
          .waitFor();
        await page.waitForTimeout(100);
        note(
          `  Enter on Settings → ${page.url().replace(hub.base, "")}, focus ${await focused(page)}`,
        );
        await page.keyboard.press(paletteKey);
        await input.waitFor();
        note(`  ${paletteKey} → focus ${await focused(page)}`);
        await page.keyboard.type("rul");
        note(
          `  type "rul" → active "${(await page.locator("[role=option][aria-selected=true]").textContent()) ?? ""}"`,
        );
        await page.keyboard.press("ArrowDown");
        note(
          `  ↓ → active "${(await page.locator("[role=option][aria-selected=true]").textContent()) ?? ""}"`,
        );
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("Enter");
        await page.getByRole("heading", { level: 1, name: "Rules" }).waitFor();
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await page.waitForTimeout(50);
        note(
          `  Enter → ${page.url().replace(hub.base, "")}, focus ${await focused(page)}`,
        );
        await page.getByRole("link", { name: "Events" }).focus();
        await page.keyboard.press(paletteKey);
        await input.waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await page.waitForTimeout(100);
        note(
          `  ${paletteKey} from the Events link, then Esc → focus ${await focused(page)}`,
        );
        await page.keyboard.press(paletteKey);
        await input.waitFor();
        await page.keyboard.press("Escape");
        await page.keyboard.press(paletteKey);
        await page.waitForTimeout(400);
        note(
          `  ${paletteKey}, Esc, then ${paletteKey} during the fade → palette ${(await page.getByRole("dialog").isVisible()) ? "stays open" : "closed ✗"}, focus ${await focused(page)}`,
        );
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
      }

      note("\n### Session ended");
      await page.goto(`${hub.base}/apps?q=shop`);
      await page.getByRole("heading", { level: 1, name: "Apps" }).focus();
      hub.resetOperatorToken();
      // ADR-0007 §7: the stream re-authenticates within 5 s and closes.
      await page
        .getByText("Signed out of hub.local.")
        .waitFor({ timeout: 15_000 });
      await page.waitForTimeout(300);
      note(
        `  reset → card "${(await page.locator('aside [role="group"]').getAttribute("aria-label")) ?? ""}", focus ${await focused(page)}, title "${await page.title()}"`,
      );
      await shot(page, `signed-out-notice-${theme}`);
      violations += await axe(page, `signed-out notice ${theme}`);
      await signIn(page, hub.token);
      await page.getByRole("heading", { level: 1, name: "Apps" }).waitFor();
      await page.getByRole("group", { name: /online/ }).waitFor();
      note(`  new token → ${page.url().replace(hub.base, "")}`);
      await context.close();
    }
    violations += await pages(browser, hub);
    violations += await eventsPages(browser);
    violations += await auditPages(browser);
    violations += await contractsPages(browser);
  } finally {
    await browser.close();
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  }

  note(`\naxe violations and pairing/pill mismatches: ${String(violations)}`);
  note(`Measurements off the artboard: ${String(mismatches)}`);
  note(
    `CSP errors and page errors: ${cspErrors.length === 0 ? "none" : cspErrors.join("; ")}`,
  );
  writeFileSync(join(out, "report.md"), `${log.join("\n")}\n`);
  if (violations > 0 || mismatches > 0 || cspErrors.length > 0)
    process.exitCode = 1;
}

/**
 * ONLY=contracts: the Contracts page alone, on its own seeded hub. It
 * needs the hub's build, which embeds the dashboard's.
 */
async function contractsOnly() {
  if (process.env["SKIP_BUILD"] === undefined) {
    const build = spawnSync("make", ["build"], { cwd: root, stdio: "inherit" });
    if (build.status !== 0) throw new Error("make build failed");
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: findChrome() });
  let bad: number;
  try {
    bad = await contractsPages(browser);
  } finally {
    await browser.close();
  }
  note(`\naxe violations and page errors: ${String(bad)}`);
  writeFileSync(join(out, "report.md"), `${log.join("\n")}\n`);
  if (bad > 0) process.exitCode = 1;
}

/**
 * Eight apps with four MCP servers that hold each state of a bearer token
 * (credential spec §2): mailer none, docs set, tickets unreadable, wiki for
 * an old address. Hosts follow the spec's sample, acme.internal.
 */
function credentialHub(now: number): FixtureHub {
  const stored = (
    state: ServerCredential["state"],
    origin: string,
  ): ServerCredential => ({
    kind: "bearer",
    origin,
    setAt: new Date(now - 3 * 24 * 60 * MIN_MS).toISOString(),
    state,
  });
  return serversHub(now, [
    ["mailer", 0xc1a8, null],
    ["docs", 0xd0c5, stored("ok", "https://docs.acme.internal")],
    ["tickets", 0x71c4, stored("unreadable", "https://tickets.acme.internal")],
    ["wiki", 0x91f1, stored("other_origin", "https://old-wiki.acme.internal")],
  ]);
}

/**
 * Eight apps with MCP servers in each state of an OAuth sign-in (credential
 * spec §8.1): mailer none, docs signed in, tickets retrying a refresh since
 * a time today, wiki and files refused or ended (sign in again), forms
 * unreadable, sheets for an old address.
 */
function oauthHub(now: number): FixtureHub {
  const at = new Date(now);
  at.setHours(Math.max(0, at.getHours() - 1), 2, 0, 0);
  const grant = (
    id: string,
    state: ServerCredential["state"],
    refreshFailure: ServerCredential["refreshFailure"] = null,
    origin = `https://${id}.acme.internal`,
  ): ServerCredential => ({
    kind: "oauth",
    origin,
    setAt: new Date(now - 3 * 24 * 60 * MIN_MS).toISOString(),
    state,
    issuer: "https://auth.acme.internal",
    expiresAt: new Date(now + 40 * MIN_MS).toISOString(),
    refreshFailure,
  });
  const failed = at.toISOString();
  return serversHub(now, [
    ["mailer", 0xc1a8, null],
    ["docs", 0xd0c5, grant("docs", "ok")],
    [
      "tickets",
      0x71c4,
      grant("tickets", "ok", {
        at: failed,
        failure: "unreachable",
        error: null,
      }),
    ],
    [
      "wiki",
      0x91f1,
      grant("wiki", "needs_consent", {
        at: failed,
        failure: "refused",
        error: "invalid_grant",
      }),
    ],
    [
      "files",
      0xf11e,
      grant("files", "needs_consent", {
        at: failed,
        failure: "no_refresh_token",
        error: null,
      }),
    ],
    ["forms", 0xf0a5, grant("forms", "unreadable")],
    [
      "sheets",
      0x5ee7,
      grant("sheets", "other_origin", null, "https://old-sheets.acme.internal"),
    ],
  ]);
}

/** eightApps with mailer replaced by MCP servers holding these credentials. */
function serversHub(
  now: number,
  servers: [string, number, ServerCredential | null][],
): FixtureHub {
  const base = eightApps(now);
  const mailer = base.apps.find((a) => a.app === "mailer");
  if (mailer === undefined) throw new Error("eightApps has no mailer");
  const server = (id: string): App => ({
    ...mailer,
    app: id,
    transport: { kind: "mcp", url: `https://${id}.acme.internal/mcp` },
    current: { ...mailer.current, app: id },
  });
  const tokens: Token[] = servers.map(([id, n, serverCredential]) => ({
    id: `tok_${n.toString(16)}000000000000`,
    kind: "app",
    app: id,
    prefix: `kpl_live_${n.toString(16)}`,
    scopes: ["actions:serve"],
    createdAt: new Date(now - 5 * 24 * 60 * MIN_MS).toISOString(),
    lastUsedAt: new Date(now - 2 * MIN_MS).toISOString(),
    serverCredential,
  }));
  const ids = new Set(servers.map(([id]) => id));
  return {
    ...base,
    apps: [
      ...base.apps.filter((a) => a.app !== "mailer" && !ids.has(a.app)),
      ...servers.map(([id]) => server(id)),
    ].sort((a, b) => (a.app < b.app ? -1 : 1)),
    tokens: [
      ...base.tokens.filter((t) => t.app !== "mailer" && !ids.has(t.app)),
      ...tokens,
    ].sort((a, b) => (a.app < b.app ? -1 : 1)),
  };
}

const MIN_MS = 60_000;

/**
 * ONLY=credentials: an MCP server's bearer token on Settings › Pairing and
 * tokens (credential spec §7), on the fake hub in both themes: the four
 * states of the line, the panel for Set and for Replace from unreadable,
 * checking, a refused token, saved with a paused rule, the confirmation row
 * with a credential and the revoked row, and the panel at 375px. The PUT
 * and DELETE are page.route'd; axe runs on each state.
 */
async function credentialsPages(browser: Browser): Promise<number> {
  let bad = 0;
  const now = Date.now();
  const fake = new FakeHub(credentialHub(now), noEvents(now));
  await fake.start();
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({
      status,
      contentType:
        status >= 400 ? "application/problem+json" : "application/json",
      body: JSON.stringify(body),
    });
  try {
    for (const theme of themes) {
      note(`\n## Settings, an MCP server's bearer token, ${theme}`);
      fake.apps = credentialHub(now);
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        colorScheme: theme,
        // The panel rises in; screenshots want it settled.
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const card = page.locator("section.tokens-host");
      const panel = page.getByRole("region", { name: /^Bearer token for/ });
      const capture = async (name: string) => {
        await shot(page, `${name}-${theme}`, "full");
        await card.screenshot({ path: join(out, `${name}-card-${theme}.png`) });
        note(`  screenshot ${name}-card-${theme}.png`);
        bad += await axe(page, `${name} ${theme}`);
      };

      await visit(page, `${fake.base}/settings/pairing`);
      await card
        .getByText("No sign-in or bearer token", { exact: true })
        .waitFor();
      await capture("credential-states");
      await sideBySide(
        context,
        `credential-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `credential-states-${theme}.png`)],
        [
          "Artboard (dark only)",
          join(root, "design/artboards/dashboard/settings.png"),
        ],
      );

      note("\n### The panel");
      await page
        .getByRole("button", { name: "Set bearer token for mailer" })
        .click();
      await capture("credential-panel-set");
      await panel.getByRole("button", { name: "Cancel" }).click();
      await page
        .getByRole("button", { name: "Replace bearer token for tickets" })
        .click();
      await capture("credential-panel-replace-unreadable");
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: "Replace bearer token for wiki" })
        .click();
      await capture("credential-panel-replace-other-origin");
      await page.keyboard.press("Escape");

      note("\n### Checking, refused, saved with a paused rule");
      let held: Route | undefined;
      await page.route("**/api/v1/tokens/*/server-credential", (route) => {
        held = route;
      });
      await page
        .getByRole("button", { name: "Set bearer token for mailer" })
        .click();
      await panel
        .getByLabel("Bearer token", { exact: true })
        .fill("sk_live_4f9c2a7e");
      await panel.getByRole("button", { name: "Save token" }).click();
      await panel.getByText("Checking it with").waitFor();
      await capture("credential-checking");
      if (held === undefined) throw new Error("no PUT was held");
      await json(held, 502, {
        type: "https://koopla.dev/docs/errors/mcp_unreachable",
        title: "The hub can't reach the MCP server.",
        status: 502,
        detail: "It answered 401 to the bearer token the hub sent.",
        code: "mcp_unreachable",
        reason: "authorization_refused",
      } satisfies Problem);
      await panel.getByText("refused this token").waitFor();
      await capture("credential-refused");
      await page.unroute("**/api/v1/tokens/*/server-credential");

      await page.route("**/api/v1/tokens/*/server-credential", (route) => {
        // Stored: the refetch after the PUT lists it, as the hub would.
        fake.apps.tokens = fake.apps.tokens.map((t) =>
          t.app === "mailer"
            ? {
                ...t,
                serverCredential: {
                  kind: "bearer",
                  origin: "https://mailer.acme.internal",
                  setAt: new Date().toISOString(),
                  state: "ok",
                },
              }
            : t,
        );
        return json(route, 200, {
          app: "mailer",
          outcome: "published",
          version: "2.0.0",
          previous: "1.0.0",
          tools: 2,
          skipped: [],
          relaxed: [],
          rules: {
            using: 1,
            paused: [
              {
                rule: "receipt-on-order",
                on: "shop.order.paid",
                call: "mailer.send_receipt",
                findings: [
                  {
                    code: "required_added",
                    effect: "breaking",
                    at: "/actions/send_receipt/input",
                    path: ["locale"],
                    reason: "is now required",
                    rules: [{ rule: "receipt-on-order", fields: [] }],
                  },
                ],
              },
            ],
          },
        } satisfies McpSync);
      });
      await panel.getByRole("button", { name: "Save token" }).click();
      await panel.getByRole("button", { name: "Done" }).waitFor();
      await capture("credential-saved-paused");
      await panel.getByRole("button", { name: "Done" }).click();
      await page.unroute("**/api/v1/tokens/*/server-credential");
      await capture("credential-saved");

      note("\n### Revoke with a credential");
      await page.route("**/api/v1/tokens/*", (route) => {
        if (route.request().method() !== "DELETE") return route.fallback();
        const id = route.request().url().split("/").at(-1) ?? "";
        fake.apps.tokens = fake.apps.tokens.filter((t) => t.id !== id);
        return route.fulfill({ status: 204 });
      });
      await page
        .getByRole("button", { name: /^Revoke token for docs / })
        .click();
      await capture("credential-revoke-confirm");
      await page
        .getByRole("button", { name: "Revoke token", exact: true })
        .click();
      await card.getByText("Bearer token deleted", { exact: true }).waitFor();
      await capture("credential-revoked");
      await context.close();

      note("\n### 375px");
      fake.apps = credentialHub(now);
      const narrow = await browser.newContext({
        viewport: { width: 375, height: 812 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      const small = await narrow.newPage();
      small.on("pageerror", (e) => errors.push(e.message));
      await visit(small, `${fake.base}/settings/pairing`);
      await small
        .getByRole("button", { name: "Replace bearer token for tickets" })
        .click();
      await small
        .getByRole("region", { name: /^Bearer token for/ })
        .screenshot({
          path: join(out, `credential-375-panel-${theme}.png`),
        });
      note(`  screenshot credential-375-panel-${theme}.png`);
      await small.screenshot({
        path: join(out, `credential-375-${theme}.png`),
        fullPage: true,
      });
      note(`  screenshot credential-375-${theme}.png`);
      bad += await axe(small, `credential 375px ${theme}`);
      const sideways = await small.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      note(
        `  the page scrolls sideways at 375px: ${sideways ? "yes ✗" : "no"}`,
      );
      if (sideways) bad++;
      await narrow.close();

      note(
        `  page errors: ${errors.length === 0 ? "none" : errors.join("; ")}`,
      );
      bad += errors.length;
    }
  } finally {
    await fake.stop();
  }
  return bad;
}

/**
 * ONLY=credentials, part two: an MCP server's OAuth sign-in on Settings
 * (credential spec §8.8), on the fake hub in both themes: the line in each
 * state of §8.1 with its buttons; the panel starting, ready with and
 * without the address note, waiting, done, denied, expired and
 * no_registration; the OAuth confirmation row and "OAuth sign-in deleted";
 * the ready panel at 375px. The consent routes are page.route'd; the stream
 * carries the consents and tokens topics as the hub would.
 */
async function oauthPages(browser: Browser): Promise<number> {
  let bad = 0;
  const now = Date.now();
  const fake = new FakeHub(oauthHub(now), noEvents(now));
  await fake.start();
  const callback = `${fake.base}/api/v1/oauth/callback`;
  const consents = new Map<string, Consent>();
  let started = 0;
  /** How the next POST answers: a consent from patch, a problem, or held. */
  let next: Partial<Consent> | Problem | "hold" = {};
  let held: (() => Promise<void>) | undefined;
  const newConsent = (token: string, patch: Partial<Consent>): Consent => {
    started++;
    const app = fake.apps.tokens.find((t) => t.id === token)?.app ?? "unknown";
    return {
      id: `cs_${started.toString(16).padStart(16, "0")}`,
      app,
      token,
      issuer: "https://auth.acme.internal",
      authorizationUrl: `https://auth.acme.internal/authorize?response_type=code&client_id=koopla&state=e2e-${String(started)}&code_challenge=e2e&code_challenge_method=S256`,
      redirectUri: callback,
      expiresAt: new Date(Date.now() + 10 * MIN_MS).toISOString(),
      state: "pending",
      reason: null,
      error: null,
      ...patch,
    };
  };
  /** The callback came: the stream says so, as the hub publishes it. */
  const settle = (id: string, patch: Partial<Consent>) => {
    const found = consents.get(id);
    if (found === undefined) throw new Error(`no consent ${id}`);
    consents.set(id, { ...found, ...patch });
    if (patch.state === "done")
      fake.apps.tokens = fake.apps.tokens.map((t) =>
        t.id === found.token
          ? {
              ...t,
              serverCredential: {
                kind: "oauth",
                origin: `https://${t.app}.acme.internal`,
                setAt: new Date().toISOString(),
                state: "ok",
                issuer: found.issuer,
                expiresAt: new Date(Date.now() + 60 * MIN_MS).toISOString(),
                refreshFailure: null,
              },
            }
          : t,
      );
    fake.send({ type: "invalidate", topics: ["consents", "tokens"] });
  };
  const last = () => `cs_${started.toString(16).padStart(16, "0")}`;
  const routeConsents = async (context: BrowserContext) => {
    await context.route("**/api/v1/tokens/*/consents", (route) => {
      const token = route.request().url().split("/").at(-2) ?? "";
      const answer = next;
      next = {};
      const reply = () => {
        if (answer !== "hold" && "status" in answer)
          return route.fulfill({
            status: answer.status,
            contentType: "application/problem+json",
            body: JSON.stringify(answer),
          });
        const c = newConsent(token, answer === "hold" ? {} : answer);
        consents.set(c.id, c);
        return route.fulfill({ status: 201, json: c });
      };
      if (answer === "hold") {
        held = reply;
        return;
      }
      return reply();
    });
    await context.route("**/api/v1/consents/*", (route) => {
      const id = route.request().url().split("/").at(-1) ?? "";
      const found = consents.get(id);
      return found === undefined
        ? route.fulfill({
            status: 404,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://koopla.dev/docs/errors/consent_not_found",
              title: "No such sign-in.",
              status: 404,
              detail: "It expired, or the hub restarted.",
              code: "consent_not_found",
            } satisfies Problem),
          })
        : route.fulfill({ json: found });
    });
    await context.route("**/api/v1/tokens/*", (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      const id = route.request().url().split("/").at(-1) ?? "";
      fake.apps.tokens = fake.apps.tokens.filter((t) => t.id !== id);
      return route.fulfill({ status: 204 });
    });
  };
  try {
    for (const theme of themes) {
      note(`\n## Settings, an MCP server's OAuth sign-in, ${theme}`);
      fake.apps = oauthHub(now);
      consents.clear();
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      await routeConsents(context);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const card = page.locator("section.tokens-host");
      const panel = page.getByRole("region", { name: /Sign(ed)? in to/ });
      const capture = async (name: string) => {
        await shot(page, `${name}-${theme}`, "full");
        await card.screenshot({ path: join(out, `${name}-card-${theme}.png`) });
        note(`  screenshot ${name}-card-${theme}.png`);
        bad += await axe(page, `${name} ${theme}`);
      };
      const signIn = (app: string) =>
        page
          .getByRole("button", {
            name: new RegExp(`^Sign in (with OAuth|again) for ${app}$`),
          })
          .click();

      await visit(page, `${fake.base}/settings/pairing`);
      await card.getByText("signed in", { exact: false }).first().waitFor();
      await capture("oauth-states");
      await sideBySide(
        context,
        `oauth-vs-artboard-${theme}`,
        [`Build, ${theme}`, join(out, `oauth-states-${theme}.png`)],
        [
          "Artboard (dark only)",
          join(root, "design/artboards/dashboard/settings.png"),
        ],
      );

      note("\n### Starting, ready, waiting, done");
      next = "hold";
      await signIn("mailer");
      await panel.getByText("Finding where").waitFor();
      await capture("oauth-starting");
      if (held === undefined) throw new Error("no POST was held");
      await held();
      held = undefined;
      await panel.getByRole("link").waitFor();
      await capture("oauth-ready");
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      await panel.getByText("Waiting for you").waitFor();
      await capture("oauth-waiting");
      settle(last(), { state: "done" });
      await panel
        .getByRole("heading", { name: "Signed in to mailer with OAuth" })
        .waitFor();
      await capture("oauth-done");
      await panel.getByRole("button", { name: "Done" }).click();

      note("\n### The address note");
      next = { redirectUri: "http://127.0.0.1:7400/api/v1/oauth/callback" };
      await signIn("docs");
      await panel.getByText("After the sign-in").waitFor();
      await capture("oauth-ready-address-note");
      await page.keyboard.press("Escape");

      note("\n### Failures");
      await signIn("tickets");
      await panel.getByRole("link").waitFor();
      settle(last(), { state: "failed", reason: "denied" });
      await panel.getByText("You denied access").waitFor();
      await capture("oauth-denied");
      await panel.getByRole("button", { name: "Close" }).click();

      await signIn("wiki");
      await panel.getByRole("link").waitFor();
      consents.delete(last());
      fake.send({ type: "invalidate", topics: ["consents"] });
      await panel.getByText("wasn't finished in time").waitFor();
      await capture("oauth-expired");
      await panel.getByRole("button", { name: "Close" }).click();

      next = {
        type: "https://koopla.dev/docs/errors/oauth_unavailable",
        title: "The hub can't sign in to the server's authorization server.",
        status: 502,
        detail: "It has no registration endpoint.",
        code: "oauth_unavailable",
        reason: "no_registration",
        authorizationServer: "https://auth.acme.internal",
      } satisfies Problem;
      await signIn("files");
      await panel.getByText("register itself").waitFor();
      await capture("oauth-no-registration");
      await panel.getByRole("button", { name: "Close" }).click();

      note("\n### Revoke with an OAuth sign-in");
      await page
        .getByRole("button", { name: /^Revoke token for docs / })
        .click();
      await capture("oauth-revoke-confirm");
      await page
        .getByRole("button", { name: "Revoke token", exact: true })
        .click();
      await card.getByText("OAuth sign-in deleted", { exact: true }).waitFor();
      await capture("oauth-revoked");
      await context.close();

      note("\n### 375px");
      fake.apps = oauthHub(now);
      const narrow = await browser.newContext({
        viewport: { width: 375, height: 812 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      await routeConsents(narrow);
      next = { redirectUri: "http://127.0.0.1:7400/api/v1/oauth/callback" };
      const small = await narrow.newPage();
      small.on("pageerror", (e) => errors.push(e.message));
      await visit(small, `${fake.base}/settings/pairing`);
      await small
        .getByRole("button", { name: "Sign in with OAuth for mailer" })
        .click();
      const smallPanel = small.getByRole("region", { name: /Sign in to/ });
      await smallPanel.getByRole("link").waitFor();
      await smallPanel.screenshot({
        path: join(out, `oauth-375-ready-${theme}.png`),
      });
      note(`  screenshot oauth-375-ready-${theme}.png`);
      // The panel rises in, and a full-page shot taken before it settles
      // draws its row blank and clips the last row.
      await small.waitForTimeout(1_500);
      await small.screenshot({
        path: join(out, `oauth-375-${theme}.png`),
        fullPage: true,
      });
      note(`  screenshot oauth-375-${theme}.png`);
      bad += await axe(small, `oauth 375px ${theme}`);
      const sideways = await small.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      note(
        `  the page scrolls sideways at 375px: ${sideways ? "yes ✗" : "no"}`,
      );
      if (sideways) bad++;
      await narrow.close();

      note(
        `  page errors: ${errors.length === 0 ? "none" : errors.join("; ")}`,
      );
      bad += errors.length;
    }
  } finally {
    await fake.stop();
  }
  return bad;
}

/**
 * ONLY=credentials, part three: /oauth/result (dashboard-oauth-result.md
 * §5) at 1440×900 and 375px in both themes: connected, denied, expired and
 * the generic page, each with axe, no sideways scroll, and no request to
 * the API or the stream.
 */
async function oauthResultPages(browser: Browser): Promise<number> {
  let bad = 0;
  const now = Date.now();
  const fake = new FakeHub(oauthHub(now), noEvents(now));
  await fake.start();
  const pages: [string, string][] = [
    ["connected", "?outcome=connected&app=mailer"],
    ["denied", "?outcome=failed&reason=denied&app=mailer"],
    ["expired", "?outcome=failed&reason=expired&app=mailer"],
    ["generic", "?outcome=what"],
  ];
  try {
    for (const theme of themes) {
      note(`\n## /oauth/result, ${theme}`);
      for (const [width, height, size] of [
        [WIDTH, HEIGHT, "1440"],
        [375, 812, "375"],
      ] as const) {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: theme,
        });
        const page = await context.newPage();
        const api: string[] = [];
        page.on("request", (r) => {
          if (new URL(r.url()).pathname.startsWith("/api/")) api.push(r.url());
        });
        for (const [name, query] of pages) {
          await visit(page, `${fake.base}/oauth/result${query}`);
          await shot(page, `oauth-result-${name}-${size}-${theme}`);
          bad += await axe(page, `oauth result ${name} ${size} ${theme}`);
          const sideways = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth,
          );
          if (sideways) {
            note(`  ${name} scrolls sideways at ${size}px ✗`);
            bad++;
          }
        }
        note(
          `  API requests at ${size}px: ${api.length === 0 ? "none" : api.join(", ")}`,
        );
        bad += api.length;
        await context.close();
      }
    }
  } finally {
    await fake.stop();
  }
  return bad;
}

/**
 * ONLY=events or ONLY=audit: that page's steps alone, on the fake hub. They
 * need the dashboard's build but not the hub's.
 */
async function fakeOnly(run: (browser: Browser) => Promise<number>) {
  if (process.env["SKIP_BUILD"] === undefined) {
    const build = spawnSync(
      "pnpm",
      ["--filter", "@koopla/dashboard", "build"],
      { cwd: root, stdio: "inherit" },
    );
    if (build.status !== 0) throw new Error("dashboard build failed");
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: findChrome() });
  let bad: number;
  try {
    bad = await run(browser);
  } finally {
    await browser.close();
  }
  note(`\naxe violations, smoothness failures and page errors: ${String(bad)}`);
  writeFileSync(join(out, "report.md"), `${log.join("\n")}\n`);
  if (bad > 0) process.exitCode = 1;
}

/**
 * ONLY=rules: the Rules page on the real hub (BORG-412 spec §16), whose
 * preview and drafts are the hub's own. invoicer and shop, invoice-on-order
 * applied as from git, and one recorded order.paid. It checks the issue's
 * "done when": a mapping edited in the dashboard previews correctly before
 * it is saved, and the saved draft exports as YAML that parses back to it.
 */
async function rulesOnly() {
  if (process.env["SKIP_BUILD"] === undefined) {
    const build = spawnSync("make", ["build"], { cwd: root, stdio: "inherit" });
    if (build.status !== 0) throw new Error("make build failed");
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const fixture = (kind: string, name: string) =>
    JSON.parse(
      readFileSync(join(root, "spec/fixtures", kind, "valid", name), "utf8"),
    ) as Record<string, unknown>;
  const dir = mkdtempSync(join(tmpdir(), "koopla-e2e-"));
  const hub = new Hub(await freePort(), join(dir, "hub.db"));
  await hub.start();
  const browser = await chromium.launch({ executablePath: findChrome() });
  let bad = 0;
  const expect = (ok: boolean, line: string) => {
    if (!ok) bad++;
    note(`  ${line}${ok ? "" : " ✗"}`);
  };
  try {
    await hub.publish(fixture("manifests", "invoicer.json"));
    const shop = await hub.pair(fixture("manifests", "shop.json"));
    const applied = await hub.api("PUT", "/api/v1/rules", {
      commit: "main@4f2a91c",
      rules: [
        {
          source: "rules/invoice-on-order.yaml",
          rule: fixture("rules", "invoice-on-order.json"),
        },
      ],
    });
    if (applied.status !== 200)
      throw new Error(`apply: ${String(applied.status)}`);
    const sent = await hub.api(
      "POST",
      "/api/v1/apps/shop/events",
      fixture("events", "order-paid.json"),
      shop.secret,
    );
    if (sent.status !== 202) throw new Error(`event: ${String(sent.status)}`);

    for (const theme of themes) {
      note(`\n## Rules, ${theme}`);
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        colorScheme: theme,
        reducedMotion: "reduce",
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${hub.base}/`);
      await signIn(page, hub.token);
      await page.getByRole("group", { name: /online/ }).waitFor();
      const at = async (name: string) => {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(400);
        await shot(page, `${name}-${theme}`);
        bad += await axe(page, `${name} ${theme}`);
      };
      const rule = `${hub.base}/rules?rule=invoice-on-order`;
      const mapping = page.getByRole("table", { name: "Mapping" });

      note("\n### The board's state and the tabs");
      await visit(page, rule);
      await mapping.waitFor();
      await at("rules");
      await sideBySide(
        context,
        `rules-vs-artboard-${theme}`,
        ["rules.png", join(root, "design/artboards/dashboard/rules.png")],
        [`invoice-on-order, ${theme}`, join(out, `rules-${theme}.png`)],
      );
      for (const tab of ["yaml", "test", "history"]) {
        await visit(page, `${rule}&tab=${tab}`);
        await at(`rules-${tab}`);
      }

      note("\n### Done when: an edited mapping previews before it is saved");
      await visit(page, rule);
      await page.getByRole("button", { name: "Edit rule" }).click();
      const billTo = page.getByRole("textbox", {
        name: "Expression for billTo",
      });
      await billTo.fill("$.customer.emial");
      const missing = mapping.getByText("source_not_found");
      await missing.waitFor({ timeout: 5_000 });
      expect(
        (await missing.count()) === 1,
        `billTo = $.customer.emial → "${(await mapping.locator("li").filter({ hasText: "source_not_found" }).first().innerText()).replace(/\s+/g, " ")}"`,
      );
      await at("rules-edit-problem");
      await billTo.fill("$lowercase($.customer.email)");
      await missing.waitFor({ state: "detached", timeout: 5_000 });
      const sample = page.getByText("ana@example.com").first();
      await sample.waitFor({ timeout: 5_000 });
      expect(
        (await mapping.getByText("source_not_found").count()) === 0,
        `billTo = $lowercase($.customer.email) → no problem, SAMPLE "${await sample.innerText()}"`,
      );
      await at("rules-edit-sample");

      note("\n### The saved draft and its YAML");
      await page.getByRole("button", { name: "Save draft" }).click();
      await page.getByRole("button", { name: "Edit draft" }).waitFor();
      await at("rules-draft");
      await visit(page, `${rule}&tab=yaml&version=draft`);
      await page.getByRole("button", { name: "Copy YAML" }).click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const drafts = (await (
        await hub.api("GET", "/api/v1/rule-drafts")
      ).json()) as { drafts: { rule: string; definition: unknown }[] };
      const draft = drafts.drafts.find((d) => d.rule === "invoice-on-order");
      expect(
        draft !== undefined &&
          isDeepStrictEqual(parseYaml(copied), draft.definition),
        `Copy YAML parses back to the hub's draft (${String(copied.split("\n").length)} lines)`,
      );
      await at("rules-yaml-draft");
      await page.getByRole("button", { name: /^Deploy from git/ }).click();
      await at("rules-deploy");
      await page.keyboard.press("Escape");

      note("\n### Other states");
      await visit(page, `${hub.base}/rules?rule=no-such-rule`);
      await at("rules-unknown");
      await page.setViewportSize({ width: 760, height: HEIGHT });
      await visit(page, rule);
      await at("rules-760");
      await page.setViewportSize({ width: WIDTH, height: HEIGHT });

      expect(
        errors.length === 0,
        `page errors: ${errors.length === 0 ? "none" : errors.join("; ")}`,
      );
      note("\n### Overview's Rules panel with a paused rule");
      const paused = await hub.api(
        "POST",
        "/api/v1/rules/invoice-on-order/pause",
      );
      if (paused.status !== 200)
        throw new Error(`pause: ${String(paused.status)}`);
      await visit(page, `${hub.base}/`);
      await at("rules-overview-paused");
      // The 2-app Overview is taller than the viewport: the whole page, and
      // the Rules panel on its own.
      await shot(page, `rules-overview-paused-full-${theme}`, "full");
      await shotOf(
        page.locator('section[aria-labelledby="rules-panel"]'),
        `rules-overview-rules-panel-${theme}`,
      );
      await sideBySide(
        context,
        `rules-overview-vs-artboard-${theme}`,
        ["overview.png", join(root, "design/artboards/dashboard/overview.png")],
        [
          `2 apps, ${theme}`,
          join(out, `rules-overview-paused-full-${theme}.png`),
        ],
      );
      await hub.api("POST", "/api/v1/rules/invoice-on-order/resume");

      // The next theme starts from the deployed rule again.
      await hub.api("DELETE", "/api/v1/rule-drafts/invoice-on-order");
      await context.close();
    }
    bad += await rulesBoardPages(browser, hub);
  } finally {
    await browser.close();
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  }
  note(`\naxe violations and failed checks: ${String(bad)}`);
  writeFileSync(join(out, "report.md"), `${log.join("\n")}\n`);
  if (bad > 0) process.exitCode = 1;
}

/**
 * What the seeded Rules board answers, swapped between steps: the fake, and
 * requests left pending (loading) or failed (error).
 */
interface Served {
  fake: FakeRules;
  hang?: RegExp;
  fail?: RegExp;
}

/** The Rules page's endpoints from a FakeRules; the real hub does the rest. */
async function serveRules(context: BrowserContext, served: Served) {
  await context.route(
    /\/api\/v1\/(apps|traffic|tokens|rules|rule-drafts|events)(\/[^?]*)?(\?.*)?$/,
    (route: Route) => {
      const req = route.request();
      const url = req.url();
      // Left unanswered until the context closes: the loading state.
      if (served.hang?.test(url) === true) return;
      if (served.fail?.test(url) === true)
        return route.fulfill(problem(500, "The hub hit an error."));
      const answer = served.fake.answer(
        req.method(),
        url,
        req.postData() === null ? null : req.postDataJSON(),
      );
      if (answer === undefined)
        return route.fulfill(problem(404, "Not found."));
      return answer.body === undefined
        ? route.fulfill({ status: answer.status })
        : route.fulfill({
            status: answer.status,
            contentType:
              answer.status >= 400
                ? "application/problem+json"
                : "application/json",
            body: JSON.stringify(answer.body),
          });
    },
  );
}

/**
 * The Rules page on the seeded board (rules-fixtures.ts), for spec §16's
 * screenshots beside rules.png, axe on each, and the keyboard log.
 */
async function rulesBoardPages(browser: Browser, hub: Hub): Promise<number> {
  let bad = 0;
  const now = Date.now();
  for (const theme of themes) {
    note(`\n## Rules board, ${theme}`);
    const served: Served = { fake: new FakeRules(rulesBoard(now), now) };
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      colorScheme: theme,
      reducedMotion: "reduce",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const signIn = await context.request.post(`${hub.base}/api/v1/session`, {
      headers: { Authorization: `Bearer ${hub.token}` },
    });
    if (signIn.status() !== 204)
      throw new Error(`sign in: ${String(signIn.status())}`);
    await serveRules(context, served);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const at = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      await shot(page, `${name}-${theme}`);
      bad += await axe(page, `${name} ${theme}`);
    };
    const rule = (id: string) => `${hub.base}/rules?rule=${id}`;
    const open = async (id: string) => {
      await visit(page, rule(id));
      await page.getByRole("heading", { level: 2, name: id }).waitFor();
    };

    note("\n### The board's state");
    await open("invoice-on-order");
    await page.getByRole("table", { name: "Mapping" }).waitFor();
    await at("board-rules");
    await sideBySide(
      context,
      `board-rules-vs-artboard-${theme}`,
      ["rules.png", join(root, "design/artboards/dashboard/rules.png")],
      [`seeded board, ${theme}`, join(out, `board-rules-${theme}.png`)],
    );

    note("\n### Pauses and pins");
    await open("invoice-to-budget");
    await page.getByRole("button", { name: "Pin to v3.0.2…" }).click();
    const pin = page.getByRole("button", {
      name: "Pin to v3.0.2",
      exact: true,
    });
    await pin.scrollIntoViewIfNeeded();
    await at("board-contract-pause-pin-picker");
    await open("start-onboarding");
    await at("board-manual-pause");
    await open("receipt-on-paid");
    await at("board-pinned");

    note("\n### Drafts");
    await open("notify-customer");
    await at("board-stale-draft");
    await open("invoice-on-order");
    await page.getByRole("button", { name: "Edit rule" }).click();
    await page
      .getByRole("textbox", { name: "Expression for amount" })
      .fill("$.amount");
    await page.waitForTimeout(500);
    const active = served.fake.fixture.hub.rules.rules.find(
      (r) => r.rule === "invoice-on-order",
    );
    served.fake.saveAnswers.push({
      status: 409,
      body: {
        type: "https://koopla.dev/docs/errors/draft_stale",
        title: "The rule changed since you started",
        status: 409,
        detail: "The rule was deployed from git since you started editing.",
        code: "draft_stale",
        digest: active?.digest ?? null,
      },
    });
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: "Keep my version" }).waitFor();
    await at("board-draft-stale-conflict");
    await page.getByRole("button", { name: "Cancel" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await at("board-discard-dialog");
    await dialog.getByRole("button", { name: /^Discard/ }).click();

    note("\n### A new rule");
    await visit(page, `${hub.base}/rules?new=1`);
    await page.getByRole("heading", { level: 2, name: "New rule" }).waitFor();
    await at("board-new-rule");
    const call = page.getByRole("combobox", { name: "Then call this action" });
    await call.fill("invoicer.create_invoice");
    await page
      .getByRole("option", { name: /^invoicer\.create_invoice/ })
      .first()
      .click();
    await at("board-new-rule-action");
    await page.getByRole("button", { name: "Cancel" }).click();
    const discard = page
      .getByRole("alertdialog")
      .getByRole("button", { name: /^Discard/ });
    if (await discard.isVisible()) await discard.click();

    note("\n### The event picker and the sample fallback");
    await open("invoice-on-order");
    await page.getByRole("button", { name: "Change" }).click();
    await page.getByRole("listbox").last().waitFor();
    await at("board-event-picker");
    await page.keyboard.press("Escape");
    await open("reorder-from-supplier");
    await at("board-sample-fallback");

    note("\n### Deploy from git");
    await open("invoice-on-order");
    await page.getByRole("button", { name: /^Deploy from git/ }).click();
    await at("board-deploy-drafts");
    await page.keyboard.press("Escape");
    served.fake.fixture.drafts = [];
    await open("invoice-on-order");
    await page.getByRole("button", { name: /^Deploy from git/ }).click();
    await at("board-deploy-no-drafts");
    await page.keyboard.press("Escape");

    note("\n### Other states");
    await open(LONG_ID);
    await at("board-long-id");
    await visit(page, rule("no-such-rule"));
    await at("board-unknown-rule");
    await page.setViewportSize({ width: 760, height: HEIGHT });
    await open("invoice-on-order");
    await at("board-760");
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    const board = served.fake;
    served.fake = new FakeRules(noRules(now), now);
    await visit(page, `${hub.base}/rules`);
    await at("board-empty-hub");
    served.fake = board;
    served.hang = /\/api\/v1\/rules(\?|$)/;
    await page.goto(`${hub.base}/rules`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForTimeout(1_200);
    await at("board-loading");
    delete served.hang;
    served.fail = /\/api\/v1\/rules(\?|$)/;
    await page.goto(`${hub.base}/rules`);
    await page
      .getByText(/Couldn't/)
      .first()
      .waitFor({ timeout: 10_000 });
    await at("board-error");
    delete served.fail;

    note("\n### Overview and Rule lanes with a paused rule");
    await visit(page, `${hub.base}/`);
    await at("board-overview-paused");
    await sideBySide(
      context,
      `board-overview-vs-artboard-${theme}`,
      [
        "overview-56-apps.png",
        join(root, "design/artboards/dashboard/overview-56-apps.png"),
      ],
      [`60 apps, ${theme}`, join(out, `board-overview-paused-${theme}.png`)],
    );
    await visit(page, `${hub.base}/apps?view=lanes`);
    await at("board-rule-lanes-paused");
    await sideBySide(
      context,
      `board-rule-lanes-vs-artboard-${theme}`,
      [
        "apps-rule-lanes.png",
        join(root, "design/artboards/dashboard/apps-rule-lanes.png"),
      ],
      [`60 apps, ${theme}`, join(out, `board-rule-lanes-paused-${theme}.png`)],
    );

    if (theme === "dark") bad += await rulesKeyboard(page, hub);
    if (errors.length > 0) {
      bad += errors.length;
      note(`  page errors: ${errors.join("; ")} ✗`);
    }
    await context.close();
  }
  return bad;
}

/**
 * Spec §16's keyboard log on the seeded board: keys only, from the search
 * box, with focus after each key. Returns 1 if a step never reached its
 * control.
 */
async function rulesKeyboard(page: Page, hub: Hub): Promise<number> {
  note("\n### Keyboard log (dark)");
  let missed = 0;
  const key = async (k: string, why = "") => {
    await page.keyboard.press(k);
    await page.waitForTimeout(150);
    note(`  ${k}${why === "" ? "" : ` (${why})`} → ${await focused(page)}`);
  };
  /** Tab until focus matches, at most 40 times; each Tab is logged. */
  const tabTo = async (target: RegExp, back = false) => {
    for (let i = 0; i < 40; i++) {
      await key(back ? "Shift+Tab" : "Tab");
      if (target.test(await focused(page))) return;
    }
    missed = 1;
    note(`  never reached ${String(target)} ✗`);
  };
  await visit(page, `${hub.base}/rules?rule=invoice-on-order`);
  await page.getByRole("searchbox", { name: "Filter rules" }).focus();
  note(`  start → ${await focused(page)}`);
  await page.keyboard.type("invoice");
  note(`  type "invoice" → ${await focused(page)}`);
  await tabTo(/^button "All"/);
  await key("Tab", "the next chip");
  await tabTo(/^option /);
  await key("ArrowDown");
  await key("ArrowUp");
  await tabTo(/^button "Edit rule"/);
  await key("Enter");
  await tabTo(/^textbox "Expression for amount"/);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("$.amount");
  note(`  type "$.amount" → ${await focused(page)}`);
  await tabTo(/^button "\+ Add field"/);
  await key("Enter");
  await tabTo(/^button "Remove field row 4"/);
  await key("Enter");
  await tabTo(/^textbox "Expression for billTo"/, true);
  await key("ControlOrMeta+s", "save");
  await page.getByRole("button", { name: "Export" }).waitFor();
  await tabTo(/^button "Export"/, true);
  await key("Enter");
  await tabTo(/^button "Copy YAML"/);
  await key("Enter");
  await tabTo(/^button "Pause rule"/, true);
  await key("Enter");
  await page.getByRole("searchbox", { name: "Filter rules" }).focus();
  note(`  (focus moved to the search box) → ${await focused(page)}`);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("budget");
  note(`  type "budget" → ${await focused(page)}`);
  await tabTo(/^option "invoice-to-budget/);
  await key("Enter");
  await tabTo(/^button "Pin to v3\.0\.2…"/);
  await key("Enter");
  await tabTo(/^button "Pin to v3\.0\.2"/);
  await key("Enter");
  return missed;
}

await main();
