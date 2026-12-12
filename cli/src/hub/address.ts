// Hub addresses: parsing, normalising and showing them (ADR-0016 §2). Pure.

/** The SDK's default hub, and the address pair probes when nothing is set. */
export const DEFAULT_HUB = "http://localhost:7400";

/** Why a string isn't a hub address. */
export type AddressProblem =
  "malformed" | "scheme" | "credentials" | "query" | "fragment";

export type ParsedAddress =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly problem: AddressProblem };

const SCHEME = /^([a-z][a-z0-9+.-]*):\/\//iu;

/**
 * Parses an address as typed. http: and https: only. A bare
 * host[:port][/path] gets http:// on loopback and https:// elsewhere. The
 * result has no trailing /, and a default port is dropped.
 */
export function parseHubAddress(input: string): ParsedAddress {
  const text = input.trim();
  if (text === "") return { ok: false, problem: "malformed" };
  const scheme = SCHEME.exec(text)?.[1]?.toLowerCase();
  if (scheme !== undefined && scheme !== "http" && scheme !== "https")
    return { ok: false, problem: "scheme" };
  let url = URL.parse(scheme === undefined ? `http://${text}` : text);
  if (url === null || url.hostname === "")
    return { ok: false, problem: "malformed" };
  if (url.username !== "" || url.password !== "")
    return { ok: false, problem: "credentials" };
  if (url.search !== "" || text.includes("?"))
    return { ok: false, problem: "query" };
  if (url.hash !== "" || text.includes("#"))
    return { ok: false, problem: "fragment" };
  if (scheme === undefined && !isLoopbackHost(url.hostname)) {
    url = URL.parse(`https://${text}`);
    if (url === null) return { ok: false, problem: "malformed" };
  }
  const path = url.pathname.replace(/\/+$/u, "");
  return { ok: true, url: `${url.protocol}//${url.host}${path}` };
}

/** localhost, 127.0.0.0/8 or [::1]. */
export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(hostname)
  );
}

/** Whether a normalised address is on this machine. */
export function isLoopback(address: string): boolean {
  return isLoopbackHost(new URL(address).hostname);
}

/** The port a normalised address connects to: 7400, or 80 and 443 by default. */
export function portOf(address: string): string {
  const url = new URL(address);
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

/** The host name of a normalised address: hub.lan. */
export function hostOf(address: string): string {
  return new URL(address).hostname;
}

/**
 * The address as a hint shows it: without its scheme when typing it back
 * would give the same hub (localhost:7400, acme.dev/koopla), whole otherwise
 * (http://hub.lan:7400).
 */
export function shortAddress(address: string): string {
  const url = new URL(address);
  const bare = isLoopbackHost(url.hostname) ? "http:" : "https:";
  return url.protocol === bare
    ? address.slice(url.protocol.length + 2)
    : address;
}

/**
 * A site as copy names it, such as an MCP server or an authorization
 * server: its host when it's https://, its whole origin otherwise
 * (mailer.acme.internal, http://127.0.0.1:4101), as spec cli-pair §2.1
 * writes addresses.
 */
export function siteOf(address: string): string {
  const url = URL.parse(address);
  if (url === null) return address;
  return url.protocol === "https:" ? url.host : url.origin;
}

/** The names of this machine that count as one (ADR-0034 §12). */
const THIS_MACHINE = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Whether two addresses are at the same origin: the same scheme, port and
 * host, where 127.0.0.1, localhost and [::1] are one host.
 */
export function sameOrigin(a: string, b: string): boolean {
  const key = (address: string): string | undefined => {
    const url = URL.parse(address);
    if (url === null) return undefined;
    const host = THIS_MACHINE.has(url.hostname) ? "localhost" : url.hostname;
    return `${url.protocol}//${host}:${portOf(address)}`;
  };
  const first = key(a);
  return first !== undefined && first === key(b);
}
