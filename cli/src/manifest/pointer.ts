// RFC 6901 JSON Pointers into koopla.json.

/** One reference token: "~" → "~0", "/" → "~1". */
export function pointerOf(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** "/actions/refund_order/input" from its tokens. */
export function pointer(...tokens: readonly string[]): string {
  return tokens.map((token) => `/${pointerOf(token)}`).join("");
}
