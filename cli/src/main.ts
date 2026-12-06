#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { run } from "./cli.js";

function packageVersion(): string {
  const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  const pkg: unknown = JSON.parse(raw);
  if (
    typeof pkg === "object" &&
    pkg !== null &&
    "version" in pkg &&
    typeof pkg.version === "string"
  ) {
    return pkg.version;
  }
  throw new Error("@koopla/cli: package.json has no version");
}

process.exitCode = run(process.argv.slice(2), packageVersion(), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
