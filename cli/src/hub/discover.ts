// Finding the hub (ADR-0016 §2, spec cli-pair §2): the one address to probe,
// where it came from, and what to say when it doesn't answer.
import { t, type Try, type UnreachableContext } from "../kit/index.js";
import {
  DEFAULT_HUB,
  isLoopback,
  parseHubAddress,
  portOf,
  type AddressProblem,
} from "./address.js";
import { HubClient, TIMEOUTS, type ClientOptions } from "./client.js";
import { commandArgv, type CommandLine } from "./errors.js";

/**
 * Where an address came from: --hub, KOOPLA_HUB in the environment or in
 * .env.local, the default, or typed at the prompt. --json's details.source.
 */
export type Source = "flag" | "env" | "env_file" | "default" | "answer";

export interface Candidate {
  readonly hub: string;
  readonly source: Source;
}

export type CandidateRead =
  | { readonly ok: true; readonly candidate: Candidate }
  | {
      readonly ok: false;
      /** "--hub" or "KOOPLA_HUB" */
      readonly name: string;
      readonly value: string;
      readonly problem: AddressProblem;
    };

/** The first of --hub, KOOPLA_HUB in the environment, in .env.local, or the default. */
export function candidateOf(sources: {
  readonly flag: string | undefined;
  readonly env: string | undefined;
  readonly envFile: string | undefined;
}): CandidateRead {
  const pick = (value: string, source: Source, name: string): CandidateRead => {
    const parsed = parseHubAddress(value);
    return parsed.ok
      ? { ok: true, candidate: { hub: parsed.url, source } }
      : { ok: false, name, value, problem: parsed.problem };
  };
  if (sources.flag !== undefined) return pick(sources.flag, "flag", "--hub");
  if (present(sources.env)) return pick(sources.env, "env", "KOOPLA_HUB");
  if (present(sources.envFile))
    return pick(sources.envFile, "env_file", "KOOPLA_HUB");
  return { ok: true, candidate: { hub: DEFAULT_HUB, source: "default" } };
}

const present = (value: string | undefined): value is string =>
  value !== undefined && value.trim() !== "";

/**
 * Probes a candidate: 1 s for the default, 5 s for an address someone gave.
 * Fails with HubUnreachableError, whose copy fits the source, or
 * NotAHubError.
 */
export async function probe(
  candidate: Candidate,
  options: ClientOptions,
): Promise<HubClient> {
  const client = new HubClient(candidate.hub, options);
  await client.probe({
    timeout:
      candidate.source === "default" ? TIMEOUTS.localProbe : TIMEOUTS.probe,
    unreachable: () => unreachableContext(candidate, options.command),
  });
  return client;
}

/** spec cli-pair §2.2: the why and the tries, per source. */
export function unreachableContext(
  { hub, source }: Candidate,
  command: CommandLine,
): UnreachableContext {
  const argv = commandArgv(command);
  const details = { source };
  const local: Try[] =
    hub === DEFAULT_HUB
      ? []
      : [
          {
            label: "or use the local hub",
            command: t.koopla(...argv, "--hub", DEFAULT_HUB),
          },
        ];
  switch (source) {
    case "default":
      return {
        tries: [
          {
            label: "start one",
            command: t.command("docker run -p 127.0.0.1:7400:7400 koopla/hub"),
          },
          {
            label: "or use another hub",
            command: t.koopla(...argv, "--hub", "https://hub.acme.internal"),
          },
        ],
        details,
      };
    case "env":
      return {
        why: "KOOPLA_HUB points here.",
        tries: [{ label: "check the address in KOOPLA_HUB" }, ...local],
        details,
      };
    case "env_file":
      return {
        why: "KOOPLA_HUB in .env.local points here.",
        tries: [{ label: "check KOOPLA_HUB in .env.local" }, ...local],
        details,
      };
    case "flag":
    case "answer":
      return {
        tries: isLoopback(hub)
          ? [
              {
                label: "start one",
                command: t.command(
                  `docker run -p 127.0.0.1:${portOf(hub)}:7400 koopla/hub`,
                ),
              },
            ]
          : [{ label: "check that a hub runs at that address" }],
        details,
      };
  }
}
