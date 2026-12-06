/** Why a pasted value can't be an operator token (sign-in spec §3). */
export type TokenProblem = "empty" | "appToken" | "malformed";

/** kpl_op_ and 64 lowercase hex characters (ADR-0007 §2). */
const OPERATOR_TOKEN = /^kpl_op_[0-9a-f]{64}$/;

/**
 * Reads a pasted operator token. Whitespace and line breaks around it are
 * dropped: the hub prints the token indented, and terminal copies often end
 * with a newline.
 */
export function readOperatorToken(
  pasted: string,
): { token: string } | { problem: TokenProblem } {
  const token = pasted.trim();
  if (token === "") return { problem: "empty" };
  if (token.startsWith("kpl_live_")) return { problem: "appToken" };
  if (!OPERATOR_TOKEN.test(token)) return { problem: "malformed" };
  return { token };
}
