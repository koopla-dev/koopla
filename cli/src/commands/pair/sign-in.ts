// The browser sign-in of pair --mcp (ADR-0034 §6, §12, spec cli-pair
// §9.8): the hub starts an OAuth sign-in, pair hands the person its
// address, then asks the hub how it stands every 2 seconds until the hub
// has paired the server, the sign-in fails, or it expires. The hub pairs at
// the callback, so the CLI sends only the code, never a secret. The
// address carries the sign-in's state, and prints only on its own line.
import type { Consent, PairingPending } from "@koopla/spec/types";
import {
  ConsentFailedError,
  mcpArgv,
  McpSignInError,
  McpSignInUnavailableError,
  OAuthUnavailableError,
  sameOrigin,
  type HubClient,
  type McpFacts,
  type McpPairing,
  type SignInRoute,
} from "../../hub/index.js";
import { CancelledError } from "../../kit/index.js";
import type { Context } from "../../router/index.js";
import { exchangeOptions } from "../shared/pairing.js";
import type { Flags } from "./flags.js";
import {
  BROWSE_LEAD,
  callbackWarning,
  signedInLine,
  stoppedAside,
  waitingAside,
  waitingLabel,
} from "./sign-in-copy.js";

/** How often pair asks the hub how the sign-in stands (ADR-0034 §6). */
export const POLL_EVERY = 2000;

const MINUTE = 60_000;

/**
 * Signs the hub in to the MCP server and returns the pairing the hub made
 * at the callback, or at once when the server turns out to need no
 * sign-in. route: how the run came here, for what to try instead when the
 * hub can't sign in; label: the first request's spinner.
 */
export async function signIn(
  ctx: Context<Flags>,
  client: HubClient,
  facts: McpFacts,
  route: SignInRoute,
  label: string,
): Promise<McpPairing> {
  const { ui } = ctx;
  const send = (oauth: {
    readonly consent?: string;
  }): Promise<McpPairing | PairingPending> =>
    client.signIn(
      {
        request: {
          code: facts.code,
          mcp: { app: facts.app, url: facts.server, oauth },
        },
        code: facts.code,
        app: facts.app,
      },
      exchangeOptions(mcpArgv(facts)),
    );
  const started = await ui
    .step(label, () => send({}))
    .catch((error: unknown) => {
      if (error instanceof OAuthUnavailableError)
        throw new McpSignInUnavailableError(facts, error, route);
      throw error;
    });
  if (!("consent" in started)) return started;

  const { consent } = started;
  if (!sameOrigin(consent.redirectUri, client.hub))
    ui.warn(callbackWarning(consent.redirectUri, client.hub));
  await ui.browse(consent.authorizationUrl, BROWSE_LEAD);
  const pairing = await waitFor(ctx, facts, consent, () =>
    send({ consent: consent.id }),
  );
  ui.line("done", signedInLine(consent.issuer));
  return pairing;
}

/**
 * Asks the hub every 2 seconds until it answers with the pairing. A failed
 * sign-in is E-MCP-SIGN-IN, and so is one still pending when its expiresAt
 * passes: pair's own deadline. Ctrl-C stops the wait with one aside, since
 * the sign-in can still pair the server.
 */
async function waitFor(
  ctx: Context<Flags>,
  facts: McpFacts,
  consent: Consent,
  poll: () => Promise<McpPairing | PairingPending>,
): Promise<McpPairing> {
  const { ui } = ctx;
  const deadline = Date.parse(consent.expiresAt);
  const minutesLeft = (): number =>
    Math.max(1, Math.ceil((deadline - ctx.now()) / MINUTE));
  try {
    return await ui.step(
      waitingLabel(consent.issuer),
      async () => {
        for (;;) {
          await ctx.sleep(POLL_EVERY);
          if (ctx.signal.aborted)
            throw new CancelledError(
              ctx.signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT",
            );
          const answer = await poll();
          if (!("consent" in answer)) return answer;
          if (ctx.now() >= deadline) throw new ConsentFailedError("expired");
        }
      },
      { still: waitingAside(consent.issuer, minutesLeft()) },
    );
  } catch (error) {
    if (error instanceof ConsentFailedError)
      throw new McpSignInError(facts, consent.issuer, error);
    if (error instanceof CancelledError)
      ui.aside(stoppedAside(facts.app, minutesLeft()), {
        quiet: true,
        stderr: true,
      });
    throw error;
  }
}
