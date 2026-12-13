// What pair --mcp says about a browser sign-in (spec cli-pair §9.8).
// sign-in.ts decides when; this file decides the words. Hosts are written
// as §2.1 writes addresses, and nothing here takes a token, code or state.
import {
  isLoopbackHost,
  portOf,
  shortAddress,
  siteOf,
} from "../../hub/index.js";
import {
  count,
  t,
  type BrowseLead,
  type Text,
  type Warning,
} from "../../kit/index.js";

/** The aside before the choice (§9.8.1): both ways in, and that it's free. */
export function signInAside(server: string, issuer: string): Text {
  return [
    t.subject(siteOf(server)),
    " needs a sign-in at ",
    t.subject(siteOf(issuer)),
    ", or a bearer token. The code isn't spent.",
  ];
}

/** The choice (§9.8.1): a browser by default, since nothing is pasted. */
export const SIGN_IN_PROMPT = {
  message: "Sign in with a browser?",
  default: true,
} as const;

/** The address lines' first line (§9.8.1): never says a browser opened. */
export const BROWSE_LEAD: BrowseLead = {
  opened: "Opening the sign-in page in your browser. If nothing opens, go to:",
  manual: "Open this address in a browser to sign in:",
};

/** The wait's spinner (§9.8.1), with how to stop it as its detail. */
export function waitingLabel(issuer: string): Text {
  return [
    `Waiting for you to sign in at ${siteOf(issuer)}`,
    "  ",
    t.detail("Ctrl-C stops waiting"),
  ];
}

/** The wait without a spinner (§9.8.1): once, and never a countdown. */
export function waitingAside(issuer: string, minutes: number): Text {
  return `Waiting for the sign-in at ${siteOf(issuer)}, for up to ${count(minutes, "minute")}`;
}

/**
 * Ctrl-C while waiting (§9.8.1): the hub pairs at the callback whether or
 * not pair still waits, so stopping says so.
 */
export function stoppedAside(app: string, minutes: number): Text {
  return `Stopped waiting. A sign-in finished in the next ${count(minutes, "minute")} still pairs ${app}.`;
}

/** The line once the hub has paired (§9.8.1): its subject last. */
export function signedInLine(issuer: string): Text {
  return ["Signed in at ", t.subject(siteOf(issuer))];
}

/** The paired block's credential row for a grant (§9.8.1): never a token. */
export function oauthCredentialRow(issuer: string | undefined): Text {
  return [
    "OAuth",
    ...(issuer === undefined ? [] : [t.detail(siteOf(issuer))]),
    t.detail("sealed by the hub"),
  ];
}

/**
 * W-CALLBACK-ADDRESS (§9.8.1): after the sign-in the browser goes to the
 * redirect, which isn't at the hub address pair used. On this machine, a
 * tunnel or --public-url gets a browser elsewhere there; anywhere else,
 * --public-url with the address pair used is the likeliest fix.
 */
export function callbackWarning(redirect: string, hub: string): Warning {
  const url = URL.parse(redirect);
  const at = url === null ? redirect : shortAddress(url.origin);
  const publicUrl = t.command(`--public-url ${hub}`);
  const fix: Text =
    url !== null && isLoopbackHost(url.hostname)
      ? [
          "That's the hub's own machine. From another machine, tunnel to it with ",
          t.command(
            `ssh -L ${portOf(url.origin)}:${url.hostname}:${portOf(url.origin)} <host>`,
          ),
          ", or start the hub with ",
          publicUrl,
        ]
      : [
          "If this browser can't reach the hub there, start the hub with ",
          publicUrl,
        ];
  return {
    code: "W-CALLBACK-ADDRESS",
    message: `After the sign-in, your browser goes to ${at}`,
    context: [`not ${shortAddress(hub)}`],
    fix,
    details: { redirect, hub },
  };
}
