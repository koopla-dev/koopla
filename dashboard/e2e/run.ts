// The dashboard against a real hub in Chrome: the screenshots, the full-page
// axe run and the keyboard walkthrough the Designer's spec asks for
// (ADR-0008 §10). Each theme starts in a fresh browser and signs in through
// the sign-in panel with the token the hub printed (BORG-445). It needs Chrome, so like design/render.js it does not run
// in CI.
//
//   pnpm --filter @koopla/dashboard e2e         builds the hub first
//   SKIP_BUILD=1 pnpm --filter @koopla/dashboard e2e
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
import { chromium, type BrowserContext, type Page } from "playwright-core";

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
  clip?: { x: number; y: number; width: number; height: number },
) {
  await page.screenshot({
    path: join(out, `${name}.png`),
    ...(clip && { clip }),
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

/** axe-core on the whole page, colour contrast included. */
async function axe(page: Page, label: string): Promise<number> {
  await page.evaluate(axeSource);
  const result = await page.evaluate(() =>
    (window as unknown as { axe: { run: () => Promise<AxeResult> } }).axe.run(),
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
  const field = page.getByLabel("Operator token");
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

async function main() {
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
  } finally {
    await browser.close();
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  }

  note(`\naxe violations: ${String(violations)}`);
  note(`Measurements off the artboard: ${String(mismatches)}`);
  note(
    `CSP errors and page errors: ${cspErrors.length === 0 ? "none" : cspErrors.join("; ")}`,
  );
  writeFileSync(join(out, "report.md"), `${log.join("\n")}\n`);
  if (violations > 0 || mismatches > 0 || cspErrors.length > 0)
    process.exitCode = 1;
}

await main();
