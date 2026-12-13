// @vitest-environment jsdom
// Checks the built site in dist/ (ADR-0027 §6, §8; ADR-0028 §12). Run after a
// build, which runs Pagefind too:
// pnpm --filter @koopla/site build && pnpm --filter @koopla/site test:dist
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { ErrorCode } from "koopla/reference";
import { describe, expect, it } from "vitest";
import { isCommand, shownCommands } from "./support/commands.ts";
import { SESSION } from "../src/snippets/session.ts";
import { plainText } from "../src/snippets/transcript.ts";
import { APPS } from "../src/components/landing/graph.ts";
import { specSources } from "../src/sources/spec.ts";

const dist = join(import.meta.dirname, "..", "dist");
const REPO = join(import.meta.dirname, "..", "..");
const SITE = "https://koopla.dev";

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const parsed = new Map<string, Document>();
/** A built page, parsed once. */
function doc(file: string): Document {
  let d = parsed.get(file);
  if (d === undefined) {
    d = parse(readFileSync(file, "utf8"));
    parsed.set(file, d);
  }
  return d;
}

/** The file a site path is served from, or undefined. */
function served(pathname: string): string | undefined {
  const path = decodeURIComponent(pathname);
  const candidates = path.endsWith("/")
    ? [join(dist, path, "index.html")]
    : [join(dist, path), join(dist, path, "index.html")];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile());
}

/** Why an internal URL doesn't resolve, or undefined when it does. */
function broken(url: URL): string | undefined {
  const file = served(url.pathname);
  if (file === undefined) return "no such page";
  if (url.hash === "" || !file.endsWith(".html")) return undefined;
  const id = decodeURIComponent(url.hash.slice(1));
  return doc(file).getElementById(id) === null ? `no id ${id}` : undefined;
}

const files = existsSync(dist) ? walk(dist) : [];
const pages = files
  .filter((f) => f.endsWith(".html") && !f.includes(`${dist}/pagefind/`))
  .map((path) => ({
    path,
    name: "/" + relative(dist, path).replace(/index\.html$/, ""),
    doc: doc(path),
  }));

const css = [
  ...files
    .filter((f) => f.endsWith(".css"))
    .map((f) => readFileSync(f, "utf8")),
  ...pages.flatMap((p) =>
    [...p.doc.querySelectorAll("style")].map((s) => s.textContent),
  ),
];
const scripts = files
  .filter((f) => f.endsWith(".js"))
  .map((f) => readFileSync(f, "utf8"));

/** Whether a URL points at another origin than the site's own. */
function isOtherOrigin(url: string): boolean {
  if (url.startsWith("data:") || url.startsWith("#")) return false;
  return new URL(url, SITE).origin !== SITE;
}

describe("dist/", () => {
  it("is built", () => {
    expect(pages.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        "/",
        "/404.html",
        "/docs/",
        "/docs/quickstart/",
        "/spec/",
        "/spec/0.1/",
        "/changelog/",
      ]),
    );
  });

  describe("loads nothing from another origin (ADR-0027 §6)", () => {
    it.each(pages)("$name", ({ doc }) => {
      const loaded = [
        ...doc.querySelectorAll(
          "script[src], img[src], source[src], iframe[src], video[src], audio[src]",
        ),
      ].map((e) => e.getAttribute("src") ?? "");
      const linked = [...doc.querySelectorAll("link[href]")].map(
        (e) => e.getAttribute("href") ?? "",
      );
      const sets = [...doc.querySelectorAll("[srcset]")].flatMap((e) =>
        (e.getAttribute("srcset") ?? "")
          .split(",")
          .map((s) => s.trim().split(/\s+/)[0] ?? ""),
      );
      const outside = [...loaded, ...linked, ...sets].filter(
        (url) => isOtherOrigin(url) && !url.startsWith(SITE),
      );
      // The canonical link names the site itself, which is allowed.
      expect(outside).toEqual([]);
    });

    it("in CSS", () => {
      for (const sheet of css) {
        const urls = [...sheet.matchAll(/url\(\s*["']?([^"')]+)/g)].map(
          (m) => m[1] ?? "",
        );
        expect(urls.filter(isOtherOrigin)).toEqual([]);
        expect(sheet).not.toMatch(/@import\s+(url\()?["']?https?:/);
      }
    });
  });

  it("sets no cookies and uses no storage (ADR-0027 §6)", () => {
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) {
      expect(script).not.toMatch(
        /document\.cookie|localStorage|sessionStorage|indexedDB|sendBeacon/,
      );
    }
  });

  describe("every internal link resolves to a page or an id on it", () => {
    it.each(pages)("$name", ({ doc, name }) => {
      const page = new URL(name, SITE);
      const found: string[] = [];
      for (const a of doc.querySelectorAll("a[href]")) {
        const href = a.getAttribute("href") ?? "";
        const url = new URL(href, page);
        if (url.origin !== SITE) continue;
        const problem = broken(url);
        if (problem !== undefined) found.push(`${href} (${problem})`);
      }
      expect(found).toEqual([]);
    });
  });

  it("keeps the space between a sentence and the link after it", () => {
    // Astro drops a line break between text and a tag: the article footer
    // once read "unclear?Report a problem".
    const glued = pages.flatMap(({ doc, name }) =>
      [...doc.querySelectorAll("footer p")]
        .map((p) => p.textContent.replace(/\s+/gu, " "))
        .filter((text) => /[?.:][A-Z]/u.test(text))
        .map((text) => `${name}: ${text.trim()}`),
    );
    expect(glued).toEqual([]);
  });

  describe("every page has one h1, a language and a title", () => {
    it.each(pages)("$name", ({ doc }) => {
      expect(doc.querySelectorAll("h1")).toHaveLength(1);
      expect(doc.documentElement.lang).toBe("en");
      expect(doc.title).not.toBe("");
    });
  });

  describe("the landing page's HTML is the demo's final state (ADR-0027 §5)", () => {
    const landing = pages.find((p) => p.name === "/")?.doc;
    const terminal = landing?.querySelector("[data-terminal]");

    it("holds every line of the session", () => {
      const text = terminal?.textContent.replace(/\s+/g, " ") ?? "";
      for (const line of SESSION) {
        expect(text).toContain(plainText(line).replace(/\s+/g, " ").trim());
      }
      expect(text).toContain("exit code 1 · koopla.dev/docs/contracts");
    });

    it("draws every wire", () => {
      const wires = [...(landing?.querySelectorAll("[data-wire]") ?? [])];
      expect(wires.map((w) => w.getAttribute("data-wire"))).toEqual(
        APPS.map((a) => a.id),
      );
    });

    it("has every code panel in the HTML", () => {
      expect(
        landing?.querySelectorAll("[data-tabs] [data-tab-heading]"),
      ).toHaveLength(3);
    });

    // Without JS the panels show in order at full length (spec §7.5): a
    // panel never shrinks below its content to share the card's height.
    it("keeps each code panel at its content height", () => {
      const panels = [
        ...(landing?.querySelectorAll("[data-tabs] [role=region]") ?? []),
      ];
      expect(panels).toHaveLength(3);
      for (const panel of panels) {
        expect(panel.classList).toContain("shrink-0");
        expect(panel.classList).not.toContain("flex-1");
      }
    });
  });

  // The board's containers are content-box: 1200 px of content inside
  // their padding (Main.dc.html .wrap).
  describe("gives every padded container 1200 px of content", () => {
    it.each(pages)("$name", ({ doc }) => {
      const padded = [...doc.querySelectorAll(".max-w-page")].filter((e) =>
        [...e.classList].some((c) => /^(md:)?px-/.test(c)),
      );
      expect(padded.length).toBeGreaterThan(0);
      for (const container of padded) {
        expect(container.classList, container.tagName).toContain("box-content");
      }
    });
  });

  // The schema reference is a very long page: Geist Mono 600 swapping in
  // late shifts all of it, and Lighthouse's performance score (gated at
  // 95) drops to 94 on CI.
  describe("a schema page preloads the bold mono font", () => {
    const schema = pages.find(
      (p) => p.name === "/spec/0.1/schemas/hub-api/",
    )?.doc;
    const preloaded = (d: Document | undefined): string[] =>
      [...(d?.querySelectorAll('link[rel="preload"][as="font"]') ?? [])].map(
        (l) => l.getAttribute("href") ?? "",
      );

    it("loads geist-mono 600 first", () => {
      expect(
        preloaded(schema).some((h) => h.includes("geist-mono-latin-600")),
      ).toBe(true);
    });

    it("leaves the landing page's preloads alone", () => {
      const landing = pages.find((p) => p.name === "/")?.doc;
      expect(
        preloaded(landing).some((h) => h.includes("geist-mono-latin-600")),
      ).toBe(false);
    });
  });

  // Below 760 px the docker command takes three lines with a two-space
  // indent, so Copy keeps its place on the right at 390 px (spec §10); it
  // always copies one line.
  describe("the docker command", () => {
    const landing = pages.find((p) => p.name === "/")?.doc;
    const button = landing?.querySelector("[data-copy^='docker run']");
    const code = button
      ?.closest("[data-copy-box]")
      ?.querySelector("[data-copy-source]");
    const shown = (hidden: string) => {
      const copy = code?.cloneNode(true);
      if (!(copy instanceof Element)) return "";
      for (const e of copy.querySelectorAll(hidden)) e.remove();
      return copy.textContent;
    };

    it("copies one line", () => {
      expect(button?.getAttribute("data-copy")).toBe(
        "docker run -p 127.0.0.1:7400:7400 ghcr.io/koopla-dev/hub:0.1",
      );
    });

    it("shows two lines from 760 px", () => {
      expect(shown(".md\\:hidden")).toBe(
        "docker run -p 127.0.0.1:7400:7400 \\\n    ghcr.io/koopla-dev/hub:0.1",
      );
    });

    it("shows three lines below 760 px", () => {
      expect(shown(".max-md\\:hidden")).toBe(
        "docker run \\\n  -p 127.0.0.1:7400:7400 \\\n  ghcr.io/koopla-dev/hub:0.1",
      );
    });
  });
});

describe("the URLs the repo prints (ADR-0028 §12)", () => {
  const sources = execFileSync(
    "git",
    [
      "ls-files",
      "cli/src",
      "hub",
      "sdk-js/src",
      "dashboard/src",
      "spec/README.md",
    ],
    { cwd: REPO, encoding: "utf8" },
  )
    .split("\n")
    .filter((f) => f !== "" && !/_test\.go$|\.test\.tsx?$/u.test(f));

  it("every literal koopla.dev URL resolves", () => {
    const found = new Set<string>();
    for (const file of sources) {
      const text = readFileSync(join(REPO, file), "utf8");
      for (const match of text.matchAll(/koopla\.dev(\/[\w\-./#$]*)?/gu)) {
        const raw = match[1] ?? "/";
        const next = text.charAt(match.index + match[0].length);
        // A template that code completes is checked through the catalogues.
        if (raw.endsWith("$") && next === "{") continue;
        const path = raw.replace(/[.]+$/u, "");
        if (/\/(?:errors|cli)\/?$/u.test(path)) continue;
        // The Pages deploy copies release/install.sh in, after the build
        // (ADR-0027 §11).
        if (path === "/install.sh") {
          if (!existsSync(join(REPO, "release", "install.sh")))
            found.add(`${file}: koopla.dev${path} (no release/install.sh)`);
          continue;
        }
        const problem = broken(new URL(path, SITE));
        if (problem !== undefined)
          found.add(`${file}: koopla.dev${path} (${problem})`);
      }
    }
    expect([...found]).toEqual([]);
  });

  it("every code's page exists", async () => {
    const { codes } = (await import("koopla/reference")).reference();
    const problems = JSON.parse(
      readFileSync(join(REPO, "spec", "problem-codes.json"), "utf8"),
    ) as { codes: Record<string, unknown> };
    const urls = [
      ...codes.map((c: { docsUrl: string }) => c.docsUrl),
      ...Object.keys(problems.codes).map(
        (code) => `${SITE}/docs/errors/${code.replaceAll("_", "-")}`,
      ),
    ];
    const missing = urls.filter(
      (u: string) => broken(new URL(u)) !== undefined,
    );
    expect(missing).toEqual([]);
  });
});

// A page that shows a command the CLI doesn't have sends its reader to an
// error (BORG-495). The commands come from the CLI's registry, never a list
// kept here. A block that shows the CLI refusing an unknown command, as that
// error's own page does, shows one on purpose.
describe("every koopla command shown is in the CLI's registry", () => {
  const UNKNOWN: ErrorCode = "E-UNKNOWN-COMMAND";

  it("on every page", async () => {
    const { commands } = (await import("koopla/reference")).reference();
    const paths = commands.map((c: { path: readonly string[] }) => c.path);
    const unknown = pages.flatMap((page) =>
      [...page.doc.querySelectorAll("pre, code")]
        .filter((el) => el.tagName === "PRE" || el.closest("pre") === null)
        .map((el) => el.textContent)
        .filter((text) => !text.includes(UNKNOWN))
        .flatMap((text) => shownCommands(text))
        .filter((words) => !isCommand(words, paths))
        .map((words) => `${page.name}: koopla ${words.join(" ")}`),
    );
    expect([...new Set(unknown)]).toEqual([]);
  });
});

describe("the published schemas (ADR-0028 §4)", () => {
  it("are byte for byte the package's, at their $id", () => {
    for (const source of specSources()) {
      for (const schema of source.schemas) {
        const id = schema.json["$id"];
        expect(typeof id).toBe("string");
        const file = served(new URL(id as string).pathname);
        expect(file, String(id)).toBeDefined();
        expect(readFileSync(file ?? "", "utf8")).toBe(schema.text);
      }
    }
  });
});

describe("for coding agents (ADR-0028 §9)", () => {
  it("every link in llms.txt resolves", () => {
    const text = readFileSync(join(dist, "llms.txt"), "utf8");
    const links = [
      ...text.matchAll(/\]\((https:\/\/koopla\.dev[^)\s]*)\)/gu),
    ].map((m) => m[1] ?? "");
    expect(links.length).toBeGreaterThan(10);
    expect(links.filter((l) => broken(new URL(l)) !== undefined)).toEqual([]);
  });

  it("llms-full.txt exists", () => {
    expect(existsSync(join(dist, "llms-full.txt"))).toBe(true);
  });
});

describe("search (ADR-0028 §7)", () => {
  it("has a Pagefind index", () => {
    expect(existsSync(join(dist, "pagefind", "pagefind.js"))).toBe(true);
  });

  it("names the close button by its shown text at each width (spec §7.3)", () => {
    const close = doc(join(dist, "docs", "index.html")).querySelector(
      "[data-search-close]",
    );
    expect(close?.hasAttribute("aria-label")).toBe(false);
    const [wide, narrow] = [...(close?.children ?? [])];
    expect(wide?.classList.contains("max-md:hidden")).toBe(true);
    expect(wide?.textContent).toBe("Close search (Esc)");
    expect(narrow?.classList.contains("md:hidden")).toBe(true);
    expect(narrow?.textContent).toBe("Cancel");
  });

  it("keeps labels out of search excerpts: code bars, pills, table heads", () => {
    const ignored = (file: string, selector: string) => {
      const found = [...doc(join(dist, file)).querySelectorAll(selector)];
      return (
        found.length > 0 &&
        found.every((element) => element.closest("[data-pagefind-ignore]"))
      );
    };
    expect(ignored("docs/quickstart/index.html", "[data-code-label]")).toBe(
      true,
    );
    const error = "docs/errors/manifest-invalid/index.html";
    expect(ignored(error, "thead")).toBe(true);
    expect(ignored(error, "article .rounded-pill")).toBe(true);
  });
});
