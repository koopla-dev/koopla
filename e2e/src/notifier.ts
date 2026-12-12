// examples/notifier, the Electron app (ADR-0031 §9): pairing it, starting
// its build under Electron, and its outbox.
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Child } from "./child.ts";
import { koopla, type CliRun } from "./cli.ts";
import { childEnv } from "./env.ts";
import { examples } from "./paths.ts";

export const notifierApp = "notifier";

/** The notifier's folder: Electron runs it as it is, from its dist/. */
const folder = join(examples, "notifier");

/** Electron's CLI, which runs the binary make e2e downloads. */
const electronCli = join(folder, "node_modules/electron/cli.js");

/** One line of the outbox: a call as it arrived. */
export interface OutboxEntry {
  id: string;
  attempt: number;
  input: { title: string; body: string };
}

/**
 * Pairs the notifier with koopla pair, on a copy of its koopla.json in dir,
 * and returns the token pair wrote to .env.local there.
 */
export async function pairNotifier(
  dir: string,
  hub: string,
  code: string,
): Promise<{ pair: CliRun; token: string }> {
  const copy = join(dir, notifierApp);
  await mkdir(copy);
  await copyFile(join(folder, "koopla.json"), join(copy, "koopla.json"));
  const pair = await koopla(["pair", "--hub", hub, "--code", code], {
    cwd: copy,
  });
  const env = parseEnv(
    await readFile(join(copy, ".env.local"), "utf8").catch(() => ""),
  );
  return { pair, token: env["KOOPLA_TOKEN"] ?? "" };
}

/**
 * Starts the notifier's build under Electron, with its profile in dir. On
 * Linux it runs under xvfb-run, without Chromium's sandbox, as CI needs.
 */
export function startNotifier(
  dir: string,
  vars: { hub: string; token: string; outbox: string },
): Child {
  const electron = [
    electronCli,
    folder,
    `--user-data-dir=${join(dir, "electron")}`,
  ];
  const [command, args] =
    process.platform === "linux"
      ? ["xvfb-run", ["-a", process.execPath, ...electron, "--no-sandbox"]]
      : [process.execPath, electron];
  return Child.start(notifierApp, command, args, {
    cwd: dir,
    env: childEnv({
      KOOPLA_HUB: vars.hub,
      KOOPLA_TOKEN: vars.token,
      NOTIFIER_OUTBOX: vars.outbox,
    }),
  });
}

/** Every call the notifier took, oldest first. A missing file is none. */
export async function outbox(file: string): Promise<OutboxEntry[]> {
  const text = await readFile(file, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as OutboxEntry);
}
