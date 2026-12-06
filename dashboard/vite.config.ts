import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Ships the fonts' licence with them: the OFL asks for its text beside the
 * fonts it covers (ADR-0008 §9). Geist and Geist Mono each carry their own
 * copyright line, so the file holds both.
 */
function fontLicence(): Plugin {
  return {
    name: "koopla-font-licence",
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
  plugins: [react(), tailwindcss(), fontLicence()],
  // In development, the API and its stream come from a hub running locally
  // with its default --listen (ADR-0008 §2).
  server: {
    proxy: { "/api": "http://127.0.0.1:7400" },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Every asset is a hashed file, never a data: URL: the hub's CSP allows
    // fonts and images from its own origin only (ADR-0008 §2, §9).
    assetsInlineLimit: 0,
  },
  test: {
    environment: "jsdom",
  },
});
