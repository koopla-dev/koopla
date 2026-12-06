#!/usr/bin/env node
// The only file that touches process (ADR-0006 §4): it builds the Host,
// turns signals into an aborted signal, and sets the exit code.
import { readFileSync } from "node:fs";
import { run } from "./cli.js";
import type { Host } from "./host.js";
import { ExitCode, type OutputStream } from "./kit/index.js";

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

/** A stream that stops writing quietly once its reader has gone (EPIPE). */
function output(stream: NodeJS.WriteStream): OutputStream {
  let closed = false;
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    closed = true;
  });
  return {
    get isTTY() {
      return stream.isTTY;
    },
    get columns() {
      return stream.columns;
    },
    write(text) {
      if (!closed) stream.write(text);
    },
  };
}

const controller = new AbortController();
const onSignal = (signal: "SIGINT" | "SIGTERM") => () => {
  // A second Ctrl-C exits at once.
  if (controller.signal.aborted) process.exit(ExitCode.Interrupted);
  controller.abort(signal);
};
process.on("SIGINT", onSignal("SIGINT"));
process.on("SIGTERM", onSignal("SIGTERM"));

const host: Host = {
  stdout: output(process.stdout),
  stderr: output(process.stderr),
  stdin: process.stdin,
  env: process.env,
  cwd: process.cwd(),
  now: () => Date.now(),
  signal: controller.signal,
};

process.exitCode = await run(process.argv.slice(2), packageVersion(), host);
