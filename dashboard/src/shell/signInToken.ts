/** Why a pasted value can't be signed in with (settings spec §7). */
export type TokenProblem = "empty" | "appToken" | "invite" | "malformed";

/**
 * A member token, `kpl_mem_`, or the operator token, `kpl_op_`, each with 64
 * lowercase hex characters (ADR-0007 §2, ADR-0037 §1).
 */
const SIGN_IN_TOKEN = /^kpl_(?:mem|op)_[0-9a-f]{64}$/;

/**
 * Reads a pasted token. Whitespace and line breaks around it are dropped:
 * the hub prints the operator token indented, and terminal copies often end
 * with a newline. An app token and an invite are told apart from other
 * malformed values, because each has a place of its own.
 */
export function readSignInToken(
  pasted: string,
): { token: string } | { problem: TokenProblem } {
  const token = pasted.trim();
  if (token === "") return { problem: "empty" };
  if (token.startsWith("kpl_live_")) return { problem: "appToken" };
  if (token.startsWith("kpl_inv_")) return { problem: "invite" };
  if (!SIGN_IN_TOKEN.test(token)) return { problem: "malformed" };
  return { token };
}
