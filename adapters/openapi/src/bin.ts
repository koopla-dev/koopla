#!/usr/bin/env node
/**
 * koopla-openapi: the only file that touches the process (ADR-0037 §8):
 * its arguments, environment, exit codes and signals.
 *
 * @module
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { KooplaError } from "@koopla/sdk";
import { failureLines, UsageError } from "./errors.js";
import { generate } from "./generate.js";
import { run } from "./run.js";
import type { Files } from "./source.js";

const usage = `Usage: koopla-openapi <command> [options]

Commands:
  generate [--check]   write koopla.json from the OpenAPI document and the config
  run                  join the hub and serve calls to the upstream

Options:
  --config <path>      the config, default ./koopla-openapi.json
  --check              with generate: write nothing, exit 1 if koopla.json would change
  -h, --help           show this help
`;

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** The files beside the config, read and written with their paths as given. */
function filesIn(dir: string): Files {
  return {
    read: async (path) => {
      try {
        return await readFile(join(dir, path), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return undefined;
        }
        throw error;
      }
    },
    write: async (path, text) => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    },
  };
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: "string" },
        check: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const [command, ...extra] = parsed.positionals;
  if (parsed.values.help === true) {
    process.stdout.write(usage);
    return 0;
  }
  if (command !== "generate" && command !== "run") {
    throw new UsageError(
      command === undefined ? "no command" : `unknown command "${command}"`,
    );
  }
  if (extra.length > 0) {
    throw new UsageError(`unexpected argument "${extra[0] ?? ""}"`);
  }
  if (parsed.values.check === true && command !== "generate") {
    throw new UsageError("--check is for generate");
  }

  const config = resolve(parsed.values.config ?? "koopla-openapi.json");
  const files = filesIn(dirname(config));
  const configPath = config.slice(dirname(config).length + 1);

  if (command === "generate") {
    await generate({
      files,
      fetch,
      configPath,
      check: parsed.values.check === true,
      out: say,
    });
    return 0;
  }

  // .env.local fills in what the environment doesn't set: variables already set win.
  const local = await files.read(".env.local");
  const env = { ...parseEnv(local ?? ""), ...process.env };
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stop.abort();
    });
  }
  await run({ files, fetch, env, configPath, out: say, signal: stop.signal });
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    say(`✕ ${error.message}`);
    process.stderr.write(`\n${usage}`);
    process.exitCode = 2;
  } else {
    if (error instanceof KooplaError) {
      say(`✕ ${error.message}`);
    } else {
      for (const line of failureLines(error)) say(line);
    }
    process.exitCode = 1;
  }
}
