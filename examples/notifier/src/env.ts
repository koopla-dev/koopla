// Loads .env.local, where koopla pair writes the token, before src/koopla.ts
// reads the environment: main.ts imports this first. Variables already set
// win, so the end-to-end test's own reach the app.
import { existsSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

const envFile = fileURLToPath(new URL("../.env.local", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
