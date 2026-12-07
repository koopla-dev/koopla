// koopla.dev: a static Astro build with Tailwind on the design tokens
// (ADR-0027 §2). Markdown goes through src/markdown/pipeline.ts, not Astro's
// processor, so pages, Markdown twins and release notes share one renderer
// (ADR-0028 §1).
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Ships the fonts' licence with them: the OFL asks for its text beside the
 * fonts it covers, as the dashboard does (ADR-0008 §9).
 */
function fontLicence(): Plugin {
  return {
    name: "koopla-font-licence",
    apply: "build",
    generateBundle() {
      const licence = (pkg: string) =>
        readFileSync(
          join(import.meta.dirname, "node_modules/@fontsource", pkg, "LICENSE"),
          "utf8",
        );
      this.emitFile({
        type: "asset",
        fileName: "licenses/geist-OFL.txt",
        source: [
          "Geist (@fontsource/geist)\n\n" + licence("geist"),
          "Geist Mono (@fontsource/geist-mono)\n\n" + licence("geist-mono"),
        ].join("\n\n----\n\n"),
      });
    },
  };
}

export default defineConfig({
  output: "static",
  site: "https://koopla.dev",
  trailingSlash: "always",
  build: {
    format: "directory",
    // One request fewer on the first screen: the page's CSS goes in the HTML.
    inlineStylesheets: "always",
  },
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss(), fontLicence()],
    build: {
      // Every asset is a file of its own, never a data: URL, so a future
      // CSP can stay at default-src 'self' (ADR-0027 §11).
      assetsInlineLimit: 0,
    },
  },
});
