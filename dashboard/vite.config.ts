import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // In development, the API and its stream come from a hub running locally
  // with its default --listen (ADR-0008 §2).
  server: {
    proxy: { "/api": "http://127.0.0.1:7400" },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    environment: "jsdom",
  },
});
