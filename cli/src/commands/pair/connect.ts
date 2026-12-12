// The steps both forms of pair share (ADR-0016 §7, ADR-0025 §7): checking
// --hub and --code, finding the hub, the code, the exchange's step and the
// lines after it. index.ts pairs this app; mcp.ts an MCP server.
import type { AppRules } from "@koopla/spec/types";
import type { LocalDaemon } from "../../daemon/index.js";
import { t, type FieldValue, type Text, type Ui } from "../../kit/index.js";
import {
  badAddress,
  candidateOf,
  hostOf,
  HubClient,
  parseHubAddress,
  probe,
  TIMEOUTS,
  TokenRefusedError,
  type Candidate,
  type CommandLine,
  type RequestOptions,
} from "../../hub/index.js";
import type { Context, FlagValues } from "../../router/index.js";
import {
  addressReason,
  badCode,
  codeLine,
  codeReason,
  daemonTokenRefused,
  hubHint,
  isPairingCode,
  normaliseCode,
  rulesLine,
} from "./copy.js";
import type { Flags } from "./flags.js";

/** --hub and --code, checked before anything is asked (spec cli-pair §5). */
export function checkHubAndCode(given: FlagValues<Flags>): void {
  if (given.hub !== undefined) {
    const parsed = parseHubAddress(given.hub);
    if (!parsed.ok)
      throw badAddress("--hub", given.hub, parsed.problem, "pair");
  }
  if (given.code !== undefined && !isPairingCode(given.code))
    throw badCode(given.code);
}

/**
 * Finds the hub (spec cli-pair §2): probes the one candidate, prints the
 * header once a hub answers, asks "Hub address", and probes a typed answer
 * that differs. envHub: KOOPLA_HUB from .env.local; command: what the
 * errors say to run again; daemon: the local daemon, whose hub the hint
 * names.
 */
export async function findHub(
  ctx: Context<Flags>,
  envHub: string | undefined,
  header: Text,
  command: CommandLine,
  daemon?: LocalDaemon,
): Promise<HubClient> {
  const { ui } = ctx;
  const options = { fetch: ctx.fetch, signal: ctx.signal, command };
  const read = candidateOf({
    flag: ctx.flags.hub,
    env: ctx.env["KOOPLA_HUB"],
    envFile: envHub,
  });
  if (!read.ok) throw badAddress(read.name, read.value, read.problem, "pair");
  const client = await ui.step("Looking for a hub", () =>
    probe(read.candidate, options),
  );

  ui.aside(header);
  ui.blank();
  const address = await ui.input({
    message: "Hub address",
    hint: hubHint(read.candidate, daemon?.serves(read.candidate.hub) === true),
    default: read.candidate.hub,
    flag: "hub",
    answer: "link",
    validate: (value) => {
      const parsed = parseHubAddress(value);
      return parsed.ok ? undefined : addressReason(parsed.problem);
    },
    normalize: (value) => {
      const parsed = parseHubAddress(value);
      return parsed.ok ? parsed.url : value;
    },
  });
  if (address === client.hub) return client;
  const typed: Candidate = { hub: address, source: "answer" };
  return ui.step(`Looking for a hub at ${hostOf(address)}`, () =>
    probe(typed, options),
  );
}

/**
 * The code to pair with (ADR-0032 §7): on the local daemon with its
 * operator token and no --code, one the daemon makes, under the exchange's
 * step label; otherwise, or when the daemon refuses its file's token,
 * "Pairing code". made: the daemon made it.
 */
export async function codeFor(
  ctx: Context<Flags>,
  hub: string,
  daemon: LocalDaemon | undefined,
  command: CommandLine,
): Promise<{ readonly code: string; readonly made: boolean }> {
  const { ui } = ctx;
  const token = daemon?.serves(hub) === true ? daemon.token : undefined;
  if (ctx.flags.code === undefined && token !== undefined) {
    const client = new HubClient(hub, {
      fetch: ctx.fetch,
      signal: ctx.signal,
      command,
      token,
    });
    const code = await ui.step("Checking the code", () =>
      client
        .createPairingCode({ timeout: TIMEOUTS.read })
        .catch((error: unknown) => {
          if (error instanceof TokenRefusedError) return undefined;
          throw error;
        }),
    );
    if (code !== undefined) return { code, made: true };
    ui.warn(daemonTokenRefused());
  }
  return { code: await askCode(ui), made: false };
}

/** The line that says the code was spent. */
export function printCode(ui: Ui<keyof Flags>, made: boolean): void {
  ui.line("done", codeLine(made), ["single use, now spent"]);
}

/** "Pairing code", answered by --code (spec cli-pair §5). */
export function askCode(ui: Ui<keyof Flags>): Promise<string> {
  return ui.input({
    message: "Pairing code",
    hint: "Settings › Pairing in the dashboard",
    flag: "code",
    answer: "subject",
    validate: (value) => (isPairingCode(value) ? undefined : codeReason()),
    normalize: normaliseCode,
  });
}

/**
 * The exchange's request options (ADR-0016 §3): 30 s, and what to say when
 * the hub doesn't answer. again: the koopla command line that runs it
 * again, such as ["pair"].
 */
export function exchangeOptions(again: readonly string[]): RequestOptions {
  const runAgain = { label: "run it again", command: t.koopla(...again) };
  return {
    timeout: TIMEOUTS.exchange,
    unreachable: (reason) =>
      reason === "timeout"
        ? {
            why: "The code may be spent.",
            tries: [
              runAgain,
              {
                label:
                  "if the code is spent, get a new one in Settings › Pairing",
              },
            ],
            details: { source: "exchange" },
          }
        : { tries: [runAgain], details: { source: "exchange" } },
  };
}

/** The rules line under the published one (spec cli-pair §1, §3). */
export function printRules(
  ui: Ui<keyof Flags>,
  app: string,
  version: string,
  rules: AppRules,
): void {
  const line = rulesLine(app, version, rules.using, rules.paused.length);
  ui.line(line.ok ? "done" : "failed", line.text, line.details);
}

/** The paired block: its status line at indent 2, then its fields. */
export function printPaired(
  ui: Ui<keyof Flags>,
  app: string,
  hubName: string,
  fields: readonly (readonly [key: string, value: FieldValue])[],
): void {
  ui.line(
    "done",
    [t.subject(app), " is paired with ", t.subject(hubName)],
    [],
    { indent: 2 },
  );
  ui.fields(fields);
}

/** The app's page in the dashboard: <hub>/apps/<app>, the hub's path kept. */
export function dashboardOf(hub: string, app: string): string {
  return `${hub}/apps/${encodeURIComponent(app)}`;
}

/**
 * Whether a command is registered, for copy that names one only once it
 * exists (spec cli-pair §1, §3). Imported late: the registry imports pair.
 */
export async function registry(): Promise<(name: string) => boolean> {
  const { commands } = await import("../index.js");
  return (name) => commands.some((c) => c.path.join(" ") === name);
}
