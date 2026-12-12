// The MCP server's bearer token, checked before anything is sent (ADR-0030
// §7, §8): spec's BearerToken, plus the mistakes people make pasting one.
// Pure, and nothing here keeps or words the value.
import hubApiSchema from "@koopla/spec/hub-api.schema.json" with { type: "json" };

/** Why a value isn't a bearer token the hub would take. */
export type BearerProblem = "empty" | "prefixed" | "invalid" | "too_long";

const BEARER_DEF = hubApiSchema.$defs.BearerToken;
const BEARER_PATTERN = new RegExp(BEARER_DEF.pattern, "u");

/** The longest token the hub takes: 4,096 characters. */
export const BEARER_MAX = BEARER_DEF.maxLength;

/** "Bearer abc", "bearer\tabc": the scheme pasted with the token. */
const SCHEME = /^bearer\s/iu;

/**
 * What's wrong with a token, or undefined when the hub takes it:
 * BearerToken's 1 to 4,096 characters from ! to ~, with "Bearer " in front
 * named on its own, since the scheme is the hub's to add.
 */
export function bearerProblem(value: string): BearerProblem | undefined {
  if (value.length < BEARER_DEF.minLength) return "empty";
  if (SCHEME.test(value)) return "prefixed";
  if (!BEARER_PATTERN.test(value)) return "invalid";
  if (value.length > BEARER_DEF.maxLength) return "too_long";
  return undefined;
}

/**
 * The token --bearer-stdin read: what was piped, less one trailing line
 * break, so `echo` works as well as `printf %s`. Nothing else is trimmed.
 */
export function pipedBearer(piped: string): string {
  if (piped.endsWith("\r\n")) return piped.slice(0, -2);
  if (piped.endsWith("\n")) return piped.slice(0, -1);
  return piped;
}
