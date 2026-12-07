// The built site in Chrome: the screenshots spec §16 asks for, each beside
// the Main artboard, axe on every state, and the keyboard's Tab order
// (design/specs/site-landing.md §14). It needs Chrome, so like the
// dashboard's e2e it runs locally only, not in CI.
//
//   pnpm --filter @koopla/site build && pnpm --filter @koopla/site e2e
//
// Everything it writes goes to site/e2e-output/, which git ignores.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, normalize } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

const root = join(import.meta.dirname, "..");
const dist = join(root, "dist");
const out = join(root, "e2e-output");
const artboard = join(root, "..", "design", "artboards", "site", "landing.png");
const axeSource = readFileSync(
  join(root, "node_modules", "axe-core", "axe.min.js"),
  "utf8",
);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".txt": "text/plain",
};

interface Shot {
  readonly name: string;
  readonly width: number;
  readonly reducedMotion?: boolean;
  readonly javaScript?: boolean;
  /** Put the screenshot beside landing.png. */
  readonly beside?: boolean;
}

const SHOTS: readonly Shot[] = [
  { name: "1440", width: 1440, beside: true },
  { name: "1024", width: 1024 },
  { name: "768", width: 768 },
  { name: "390", width: 390 },
  {
    name: "1440-reduced-motion",
    width: 1440,
    reducedMotion: true,
    beside: true,
  },
  { name: "1440-no-js", width: 1440, javaScript: false, beside: true },
];

function findChrome(): string {
  const found = [
    process.env["CHROME"],
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((p) => p !== undefined && existsSync(p));
  if (found === undefined) {
    throw new Error("Chrome not found. Set CHROME to its executable path.");
  }
  return found;
}

/** Serves dist/ (and the artboard, for the side-by-sides) on a free port. */
function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(
      new URL(req.url ?? "/", "http://x").pathname,
    );
    if (path === "/__artboard.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(readFileSync(artboard));
      return;
    }
    let file = normalize(join(dist, path));
    if (!file.startsWith(dist)) {
      res.writeHead(403).end();
      return;
    }
    if (path.endsWith("/")) file = join(file, "index.html");
    if (!existsSync(file)) {
      res.writeHead(404, { "Content-Type": TYPES[".html"] });
      res.end(readFileSync(join(dist, "404.html")));
      return;
    }
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ server, origin: `http://127.0.0.1:${String(port)}` });
    });
  });
}

/** Runs every finite animation to its end: the page at rest, as people see it. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getTiming().iterations !== Infinity) {
        animation.finish();
      }
    }
  });
}

interface AxeResult {
  readonly violations: readonly {
    id: string;
    impact: string;
    nodes: unknown[];
  }[];
}

async function axe(page: Page): Promise<AxeResult> {
  await page.evaluate(axeSource);
  return page.evaluate(() =>
    (
      globalThis as unknown as {
        axe: { run: (o: unknown) => Promise<AxeResult> };
      }
    ).axe.run({
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"],
    }),
  );
}

async function shoot(
  browser: Browser,
  origin: string,
  shot: Shot,
): Promise<string[]> {
  const context = await browser.newContext({
    viewport: { width: shot.width, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: shot.reducedMotion ? "reduce" : "no-preference",
    javaScriptEnabled: shot.javaScript ?? true,
  });
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: "networkidle" });
  if (shot.javaScript !== false) await settle(page);
  const file = join(out, `landing-${shot.name}.png`);
  // Chrome's full-page capture drops the graph's container-sized drawing,
  // so the viewport grows to the whole page instead.
  const height = await page.evaluate(
    () => document.documentElement.scrollHeight,
  );
  await page.setViewportSize({ width: shot.width, height });
  if (shot.javaScript !== false) await settle(page);
  await page.screenshot({ path: file });
  const notes: string[] = [];
  if (shot.javaScript === false) {
    // axe needs script; Lighthouse and the shots with JS cover the markup.
    notes.push(`- ${shot.name}: axe not run (JavaScript off)`);
  } else {
    const result = await axe(page);
    notes.push(
      `- ${shot.name}: axe ${String(result.violations.length)} violations${result.violations
        .map((v) => ` · ${v.id} (${v.impact}, ${String(v.nodes.length)})`)
        .join("")}`,
    );
  }
  if (shot.beside) {
    const side = await context.newPage();
    const shotUrl = `data:image/png;base64,${readFileSync(file).toString("base64")}`;
    await side.setViewportSize({ width: 2920, height: 900 });
    await side.setContent(
      `<body style="margin:0;background:#000;display:flex;gap:40px;align-items:flex-start">
        <img src="${origin}/__artboard.png" width="1440"><img src="${shotUrl}" width="1440"></body>`,
    );
    await side.waitForLoadState("networkidle");
    await side.screenshot({
      path: join(out, `landing-${shot.name}-beside-board.png`),
      fullPage: true,
    });
  }
  await context.close();
  return notes;
}

/** The Tab order from the top of the page, one stop per line (spec §14). */
async function tabOrder(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: "networkidle" });
  const stops: string[] = [];
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const name =
        el.getAttribute("aria-label") ??
        el.textContent.replace(/\s+/g, " ").trim().slice(0, 40);
      const role = el.getAttribute("role") ?? el.tagName.toLowerCase();
      return `${role}: ${name}`;
    });
    // Back at the start: the page has been walked once.
    if (stop === null || stop === stops[0]) break;
    stops.push(stop);
  }
  await context.close();
  return stops;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const { server, origin } = await serve();
const browser = await chromium.launch({ executablePath: findChrome() });
try {
  const report = ["# koopla.dev landing page: e2e", "", "## axe", ""];
  for (const shot of SHOTS)
    report.push(...(await shoot(browser, origin, shot)));
  report.push("", "## Tab order at 1440", "");
  report.push(
    ...(await tabOrder(browser, origin)).map(
      (s, i) => `${String(i + 1)}. ${s}`,
    ),
  );
  writeFileSync(join(out, "report.md"), report.join("\n") + "\n");
  console.log(report.join("\n"));
} finally {
  await browser.close();
  server.close();
}
