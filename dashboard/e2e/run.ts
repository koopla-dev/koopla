// The dashboard against a real hub in Chrome: the screenshots, the full-page
// axe run and the keyboard walkthrough the Designer's spec asks for
// (ADR-0008 §10). It needs Chrome, so like design/render.js it does not run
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

/** A description of the focused element, for the walkthrough log. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return "body";
    const name =
      el.getAttribute("aria-label") ?? el.textContent.trim().slice(0, 40);
    return `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role") ?? ""}]` : ""} "${name}"`;
  });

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
  const cspErrors: string[] = [];
  try {
    for (const theme of themes) {
      note(`\n## ${theme}`);
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        colorScheme: theme,
      });
      // Sign in as the dashboard does: a session cookie from the operator token.
      const signIn = await context.request.post(`${hub.base}/api/v1/session`, {
        headers: { Authorization: `Bearer ${hub.token}` },
      });
      if (signIn.status() !== 204)
        throw new Error(`sign in: ${String(signIn.status())}`);
      const page = await context.newPage();
      page.on("console", (m) => {
        if (/Content.Security.Policy|Refused to/i.test(m.text()))
          cspErrors.push(m.text());
      });
      page.on("pageerror", (e) => cspErrors.push(e.stack ?? e.message));

      await page.goto(`${hub.base}/`);
      await page.getByRole("group", { name: /online/ }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await shot(page, `overview-${theme}`);
      violations += await axe(page, `overview ${theme}`);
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
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await hub.stop();
    rmSync(dir, { recursive: true, force: true });
  }

  note(`\naxe violations: ${String(violations)}`);
  note(
    `CSP errors and page errors: ${cspErrors.length === 0 ? "none" : cspErrors.join("; ")}`,
  );
  writeFileSync(join(out, "report.md"), `${log.join("\n")}\n`);
  if (violations > 0 || cspErrors.length > 0) process.exitCode = 1;
}

await main();
