// The team hub the links commands run against, as its operator (ADR-0017
// §2): --hub, KOOPLA_HUB or localhost, and KOOPLA_OPERATOR_TOKEN.
import type { LinkList } from "@koopla/spec/types";
import {
  HubClient,
  TIMEOUTS,
  unreachableContext,
  type RequestOptions,
} from "../../hub/index.js";
import {
  asOperator,
  operatorFor,
  warnPlainHttp,
  type TokenSource,
} from "../../operator.js";
import type { Context, FlagSpecs } from "../../router/index.js";
import { hostIn, LinkUnsupportedError } from "../shared/link.js";
import { JOB } from "./copy.js";

export const hubFlag = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The team hub (default: KOOPLA_HUB, .env.local, then localhost:7400)",
  },
} as const;

/** The team hub, its name, and how to ask it. */
export interface Team {
  readonly hub: string;
  readonly name: string;
  readonly client: HubClient;
  readonly options: RequestOptions;
  /** Runs a request, turning a refused token into its error. */
  as<T>(work: () => Promise<T>): Promise<T>;
}

export async function teamOf<F extends FlagSpecs>(
  ctx: Context<F>,
  flag: string | undefined,
  command: { readonly name: string; readonly argv: readonly string[] },
): Promise<Team> {
  const operator = await operatorFor(ctx, flag, command.name, JOB);
  const { hub } = operator.candidate;
  const client = new HubClient(hub, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command,
    token: operator.token,
  });
  warnPlainHttp(ctx.ui, hub);
  const options: RequestOptions = {
    timeout: TIMEOUTS.read,
    unreachable: () => unreachableContext(operator.candidate, command),
  };
  const source: { hub: string; tokenSource: TokenSource } = {
    hub,
    tokenSource: operator.tokenSource,
  };
  const as = <T>(work: () => Promise<T>): Promise<T> =>
    asOperator(source, work);
  const { name } = await as(() => client.hubInfo(options));
  return { hub, name, client, options, as };
}

/** GET /api/v1/links; a hub from before links fails with E-LINK-UNSUPPORTED. */
export async function linksOf(
  team: Team,
  argv: readonly string[],
): Promise<LinkList> {
  const list = await team.as(() => team.client.links(team.options));
  if (list === undefined)
    throw new LinkUnsupportedError(
      team.name || hostIn(team.hub),
      { role: "koopla", text: argv.join(" ") },
      true,
      { hub: team.hub },
    );
  return list;
}
