// koopla pair --mcp <url>: pairs an MCP server reached over streamable HTTP
// (ADR-0025 §7, spec cli-pair §9). The hub lists its tools and publishes
// them as the app's actions, so this sends only an app id and the address,
// and the server's bearer token when it needs one (ADR-0030 §8), or has
// the hub sign in to it in a browser (ADR-0034 §12, sign-in.ts). It reads
// no koopla.json and writes no file: no secret comes back.
import { localDaemon } from "../../daemon/index.js";
import {
  isLoopback,
  McpAuthorizationError,
  mcpArgv,
  ServerAuthorizationError,
  type HubClient,
  type McpFacts,
  type McpPairing,
} from "../../hub/index.js";
import type { ServerCredential } from "@koopla/spec/types";
import { t, type Text, type Ui } from "../../kit/index.js";
import { isAppId } from "../../manifest/index.js";
import { readEnvFile } from "../../env-file.js";
import {
  done,
  failed,
  type Context,
  type Outcome,
} from "../../router/index.js";
import {
  checkHubAndCode,
  codeFor,
  dashboardOf,
  findHub,
  printCode,
  printPaired,
  printRules,
  registry,
} from "./connect.js";
import { exchangeOptions } from "../shared/pairing.js";
import { bearerProblem, pipedBearer } from "./bearer.js";
import { normaliseCode, plainHttpWarning } from "./copy.js";
import {
  badApp,
  BearerStdinError,
  oauthWithBearer,
  RulesIncompatibleError,
  type PipedFacts,
  ServerAddressError,
} from "./errors.js";
import type { Flags } from "./flags.js";
import {
  appHint,
  appReason,
  BEARER_PROMPT,
  bearerAside,
  bearerReason,
  CREDENTIAL_ROW,
  MCP_HEADER,
  mcpClosing,
  publishedLine,
  refusedReason,
  relaxedFix,
  relaxedWarning,
  skippedFix,
  skippedWarning,
} from "./mcp-copy.js";
import { mcpResult, pairedResult, type PairResult } from "./result.js";
import { parseServer, suggestedApp } from "./server.js";
import { signIn } from "./sign-in.js";
import {
  oauthCredentialRow,
  SIGN_IN_PROMPT,
  signInAside,
} from "./sign-in-copy.js";

export async function mcpSession(
  ctx: Context<Flags>,
  address: string,
): Promise<Outcome<PairResult>> {
  const { ui, flags: given } = ctx;

  // 1. The flags, before anything is asked.
  const parsed = parseServer(address);
  if (!parsed.ok) throw new ServerAddressError(address, parsed.problem);
  const server = parsed.url;
  if (given.app !== undefined && !isAppId(given.app)) throw badApp(given.app);
  checkHubAndCode(given);
  if (given.oauth === true && given["bearer-stdin"] === true)
    throw oauthWithBearer();
  const piped =
    given["bearer-stdin"] === true
      ? await readBearer(ctx, {
          server,
          app: given.app,
          code:
            given.code === undefined ? undefined : normaliseCode(given.code),
        })
      : undefined;

  // 2. The hub, found as for an app, then "App id" and "Pairing code". A
  // piped token is a secret going to the hub, so plain HTTP is said here.
  const again = ["pair", "--mcp", server];
  const daemon = await localDaemon(ctx);
  const client = await findHub(
    ctx,
    (await readEnvFile(ctx.cwd)).values["KOOPLA_HUB"],
    MCP_HEADER,
    { name: "pair", argv: again },
    daemon,
  );
  if (piped !== undefined) warnPlainHttp(ctx, client.hub);
  const suggested = suggestedApp(server);
  const app = await ui.input({
    message: "App id",
    hint: appHint(given.app !== undefined, suggested, server),
    ...(suggested === undefined ? {} : { default: suggested }),
    flag: "app",
    answer: "subject",
    validate: (value) => (isAppId(value) ? undefined : appReason()),
  });
  const { code, made } = await codeFor(ctx, client.hub, daemon, {
    name: "pair",
    argv: again,
  });

  // 3. The exchange: the hub lists the tools, and the code is spent. A
  // server that wants authorization spends nothing, so pair asks how the
  // hub should sign in, or for a token, and sends the same code again.
  // --oauth signs in from the start.
  const facts: McpFacts = { server, app, code };
  const exchange = exchangeWith(ui, client, facts);
  const pairing =
    given.oauth === true
      ? await signIn(
          ctx,
          client,
          facts,
          ui.interactive() ? "flag-in-terminal" : "flag",
          "Checking the code",
        )
      : await exchange("Checking the code", piped).catch(
          async (error: unknown) => {
            if (!(error instanceof ServerAuthorizationError)) throw error;
            if (piped !== undefined)
              throw new McpAuthorizationError(facts, error, "stdin");
            return authorize(ctx, client, facts, exchange, error);
          },
        );
  const { manifest, mcp: sync, rules } = pairing;
  printCode(ui, made);
  const published = publishedLine(app, manifest, sync);
  ui.line("done", published.text, published.details);
  ui.warnUnder(
    sync.skipped.map(skippedWarning),
    skippedFix(sync.skipped.length),
  );
  ui.warnUnder(
    sync.relaxed.map(relaxedWarning),
    relaxedFix(sync.relaxed.length),
  );
  printRules(ui, app, manifest.version, rules);
  ui.blank();

  // 4. The paired block: no token line, since nothing holds the secret,
  // and a credential row when the hub stored a token or grant for the
  // server.
  const hub = client.hub;
  const dashboard = dashboardOf(hub, app);
  const credential = pairing.token.serverCredential;
  printPaired(ui, app, pairing.hub.name, [
    ["server", t.link(server)],
    ...(credential === null
      ? []
      : [["credential", credentialRow(credential)] as const]),
    ["scopes", { list: pairing.token.scopes }],
    ["dashboard", t.link(dashboard)],
  ]);
  const result: PairResult = {
    ...pairedResult(app, hub, pairing),
    env_file: null,
    gitignore: null,
    mcp: mcpResult(server, sync, credential),
    dashboard,
  };

  // 5. A paused rule fails the run, as for an app (ADR-0022 §9).
  const registered = await registry();
  if (rules.paused.length > 0)
    return failed(
      result,
      new RulesIncompatibleError(
        app,
        manifest.version,
        rules.using,
        rules.paused,
        registered("rules apply"),
        true,
      ),
    );
  ui.note(mcpClosing(app));
  return done(result);
}

/** Sends the pairing under a spinner, with the server's token or without. */
type Exchange = (
  label: string,
  bearer: string | undefined,
) => Promise<McpPairing>;

function exchangeWith(
  ui: Ui<keyof Flags>,
  client: HubClient,
  facts: McpFacts,
): Exchange {
  return (label, bearer) =>
    ui.step(label, () =>
      client.pair(
        {
          request: {
            code: facts.code,
            mcp: {
              app: facts.app,
              url: facts.server,
              ...(bearer === undefined ? {} : { bearer }),
            },
          },
          code: facts.code,
          app: facts.app,
        },
        exchangeOptions(mcpArgv(facts)),
      ),
    );
}

/**
 * --bearer-stdin (§9.7.3): stdin to its end, less one trailing line break,
 * checked before anything is asked or sent. Its errors never say what was
 * read.
 */
async function readBearer(
  ctx: Context<Flags>,
  facts: PipedFacts,
): Promise<string> {
  const read = await ctx.readStdin();
  if (read === undefined) throw new BearerStdinError(facts, "tty");
  const bearer = pipedBearer(read);
  const problem = bearerProblem(bearer);
  if (problem !== undefined) throw new BearerStdinError(facts, problem);
  return bearer;
}

/** W-PLAIN-HTTP for the bearer token (§9.7.4), on a hub that isn't loopback. */
function warnPlainHttp(ctx: Context<Flags>, hub: string): void {
  if (new URL(hub).protocol === "http:" && !isLoopback(hub))
    ctx.ui.warn(plainHttpWarning(hub, "bearer token"));
}

/** The paired block's credential row: what the hub keeps, never its value. */
function credentialRow(credential: ServerCredential): Text {
  return credential.kind === "oauth"
    ? oauthCredentialRow(credential.issuer)
    : CREDENTIAL_ROW;
}

/**
 * The server wants authorization and nothing was piped (§9.7, §9.8.1).
 * When it names an authorization server and a person is at the terminal,
 * pair asks how the hub should sign in: a browser by default, or a bearer
 * token. Otherwise it asks for a token, or says how to give one when it
 * can't ask.
 */
async function authorize(
  ctx: Context<Flags>,
  client: HubClient,
  facts: McpFacts,
  exchange: Exchange,
  answer: ServerAuthorizationError,
): Promise<McpPairing> {
  const { ui } = ctx;
  const issuer = answer.authorizationServer;
  if (issuer !== undefined && ui.interactive()) {
    ui.aside(signInAside(facts.server, issuer));
    if (await ui.confirm(SIGN_IN_PROMPT))
      return signIn(ctx, client, facts, "choice", "Starting the sign-in");
    return askBearer(ctx, client.hub, facts, exchange, false);
  }
  const unaskable = ui.unaskable();
  if (unaskable !== undefined)
    throw new McpAuthorizationError(facts, answer, unaskable);
  return askBearer(ctx, client.hub, facts, exchange, true);
}

/**
 * The server wants a token and the run can ask (§9.7.1, §9.7.2): the
 * aside, unless the choice before said why, W-PLAIN-HTTP once, then the
 * secret prompt, sent with the same code under "Checking the token". A
 * refused or invalid token is asked for again in place, with no limit:
 * each try costs a tools/list and no attempt on the code. Any other answer
 * ends the run as it would without a token.
 */
async function askBearer(
  ctx: Context<Flags>,
  hub: string,
  facts: McpFacts,
  exchange: Exchange,
  aside: boolean,
): Promise<McpPairing> {
  const { ui } = ctx;
  if (aside) ui.aside(bearerAside(facts.server));
  warnPlainHttp(ctx, hub);
  let refused: Text | undefined;
  for (;;) {
    const bearer = await ui.secret({
      ...BEARER_PROMPT,
      validate: (value) => {
        const problem = bearerProblem(value);
        return problem === undefined ? undefined : bearerReason(problem);
      },
      ...(refused === undefined ? {} : { refused }),
    });
    try {
      return await exchange("Checking the token", bearer);
    } catch (error) {
      if (!(error instanceof ServerAuthorizationError)) throw error;
      refused = refusedReason(facts.server);
    }
  }
}
