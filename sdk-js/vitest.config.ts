// Tests run the TypeScript sources, so the #manifest-file subpath import
// resolves to its Node source here instead of to dist/ (ADR-0011 §3).
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "#manifest-file": fileURLToPath(
        new URL("src/manifest-file.ts", import.meta.url),
      ),
    },
  },
});
