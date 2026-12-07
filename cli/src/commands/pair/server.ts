// An MCP server's address and the app id it suggests (ADR-0025 §7). Pure.
import manifestSchema from "@koopla/spec/manifest.schema.json" with { type: "json" };
import { isAppId } from "../../manifest/index.js";

/** Why a string isn't an MCP server's address. */
export type ServerProblem = "scheme" | "credentials" | "fragment";

export type ParsedServer =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly problem: ServerProblem };

const URL_DEF = manifestSchema.$defs.url;
const URL_PATTERN = new RegExp(URL_DEF.pattern, "u");

/**
 * Parses --mcp: an http: or https: URL that transport.url accepts, with no
 * user name, password or fragment. The result is the URL as the hub gets
 * it, with its host in lower case.
 */
export function parseServer(input: string): ParsedServer {
  const text = input.trim();
  const url = URL.parse(text);
  if (
    url === null ||
    url.hostname === "" ||
    !URL_PATTERN.test(text) ||
    url.href.length > URL_DEF.maxLength
  )
    return { ok: false, problem: "scheme" };
  if (url.username !== "" || url.password !== "")
    return { ok: false, problem: "credentials" };
  if (url.hash !== "" || text.includes("#"))
    return { ok: false, problem: "fragment" };
  return { ok: true, url: url.href };
}

/** Host labels that name a role, not a server. */
const GENERIC = new Set(["localhost", "mcp", "api", "www"]);

/**
 * The app id an address suggests: its host's first label, when that is an
 * app id and not a generic one. https://mailer.acme.internal/mcp → mailer.
 */
export function suggestedApp(server: string): string | undefined {
  const label = new URL(server).hostname.split(".")[0] ?? "";
  return isAppId(label) && !GENERIC.has(label) ? label : undefined;
}
