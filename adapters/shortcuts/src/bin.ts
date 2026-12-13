#!/usr/bin/env node
/**
 * koopla-shortcuts: the only file that touches the process (ADR-0039 §7):
 * its arguments, environment, exit codes and signals.
 *
 * @module
 */
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { KooplaError } from "@koopla/sdk";
import { configFile } from "./config.js";
import { consent, type ConsentAction } from "./consent-command.js";
import { ConsentStore, kooplaHome } from "./consent.js";
import { failureLines, UsageError } from "./errors.js";
import { exec } from "./exec.js";
import { filesIn, privateFilesIn } from "./files.js";
import { generate } from "./generate.js";
import { osascriptPrompter } from "./prompt.js";
import { hubOf, run } from "./run.js";
import { tempScratch } from "./scratch.js";
import { readConfig } from "./source.js";
import { macShortcuts } from "./shortcuts.js";

const usage = `Usage: koopla-shortcuts <command> [options]

Commands:
  generate [--check]           write koopla.json from the config and this Mac's shortcuts
  run                          join the hub and run a shortcut for each call the Mac allows
  consent [list]               show what this Mac has decided about each rule
  consent allow <rule> <action>   let a rule run an action's shortcut
  consent deny <rule> <action>    stop a rule running an action's shortcut
  consent revoke <rule> <action>  forget the decision: the rule asks again

Options:
  --config <path>      the config, default ./${configFile}
  --check              with generate: write nothing, exit 1 if koopla.json would change
  -h, --help           show this help
`;

function say(line: string): void {
  process.stderr.write(`${line}\n`);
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
  const [command, ...rest] = parsed.positionals;
  if (parsed.values.help === true) {
    process.stdout.write(usage);
    return 0;
  }
  if (command !== "generate" && command !== "run" && command !== "consent") {
    throw new UsageError(
      command === undefined ? "no command" : `unknown command "${command}"`,
    );
  }
  if (parsed.values.check === true && command !== "generate") {
    throw new UsageError("--check is for generate");
  }
  if (command !== "consent" && rest.length > 0) {
    throw new UsageError(`unexpected argument "${rest[0] ?? ""}"`);
  }

  const config = resolve(parsed.values.config ?? configFile);
  const files = filesIn(dirname(config));
  const configPath = config.slice(dirname(config).length + 1);
  const shortcuts = macShortcuts(exec);
  const platform = process.platform;

  if (command === "generate") {
    await generate({
      files,
      shortcuts,
      platform,
      configPath,
      check: parsed.values.check === true,
      out: say,
    });
    return 0;
  }

  // .env.local fills in what the environment doesn't set: variables already set win.
  const local = await files.read(".env.local");
  const env = { ...parseEnv(local ?? ""), ...process.env };
  const store = new ConsentStore(
    privateFilesIn(kooplaHome(env, homedir())),
    () => new Date(),
  );

  if (command === "consent") {
    const [sub = "list", rule, action, ...extra] = rest;
    if (!["list", "allow", "deny", "revoke"].includes(sub)) {
      throw new UsageError(`unknown consent command "${sub}"`);
    }
    if (extra.length > 0 || (sub === "list" && rule !== undefined)) {
      throw new UsageError(`unexpected argument "${extra[0] ?? rule ?? ""}"`);
    }
    await consent({
      command: sub as ConsentAction,
      ...(rule === undefined ? {} : { rule }),
      ...(action === undefined ? {} : { action }),
      config: await readConfig(files, configPath),
      configPath,
      store,
      shortcuts,
      platform,
      hub: hubOf(env),
      out: say,
    });
    return 0;
  }

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stop.abort();
    });
  }
  await run({
    files,
    shortcuts,
    prompter: osascriptPrompter(exec),
    store,
    scratch: tempScratch,
    env,
    platform,
    configPath,
    out: say,
    signal: stop.signal,
  });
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
