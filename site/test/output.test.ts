// @vitest-environment jsdom
// Checks the built site in dist/ (ADR-0027 §6, §8). Run after a build:
// pnpm --filter @koopla/site build && pnpm --filter @koopla/site test:dist
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { SESSION } from "../src/snippets/session.ts";
import { plainText } from "../src/snippets/transcript.ts";
import { APPS } from "../src/components/landing/graph.ts";

const dist = join(import.meta.dirname, "..", "dist");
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

const files = existsSync(dist) ? walk(dist) : [];
const pages = files
  .filter((f) => f.endsWith(".html"))
  .map((path) => ({
    path,
    name: "/" + relative(dist, path).replace(/index\.html$/, ""),
    doc: parse(readFileSync(path, "utf8")),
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
    expect(pages.map((p) => p.name).sort()).toEqual(["/", "/404.html"]);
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

  describe("every internal link resolves", () => {
    it.each(pages)("$name", ({ doc, path }) => {
      for (const a of doc.querySelectorAll("a[href]")) {
        const href = a.getAttribute("href") ?? "";
        const url = new URL(href, SITE + "/" + relative(dist, path));
        if (url.origin !== SITE) continue;
        const file = join(
          dist,
          url.pathname.endsWith("/")
            ? url.pathname + "index.html"
            : url.pathname,
        );
        expect(existsSync(file), href).toBe(true);
        if (url.hash) {
          const target = parse(readFileSync(file, "utf8"));
          expect(target.getElementById(url.hash.slice(1)), href).not.toBeNull();
        }
      }
    });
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
  });
});
