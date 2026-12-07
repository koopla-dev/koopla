// The token koopla test checks with (ADR-0021 §4.1): KOOPLA_TOKEN from the
// environment, then from .env.local, checked for its format before any
// request. It is never read from a flag, and KOOPLA_OPERATOR_TOKEN never at
// all. Pure.

export const TOKEN_VARIABLE = "KOOPLA_TOKEN";

/** An app's own token (kpl_live_), or a CI token for one app (kpl_ci_). */
export type TokenKind = "app" | "ci";

/** Where the token came from. */
export type TokenSource = "env" | "env_file";

export interface Token {
  readonly secret: string;
  readonly kind: TokenKind;
  readonly source: TokenSource;
}

/** What a token that isn't one looks like, by its known prefix only. */
export type Malformed = "operator" | "other";

export type TokenRead =
  | ({ readonly ok: true } & Token)
  | { readonly ok: false; readonly problem: "missing" }
  | {
      readonly ok: false;
      readonly problem: Malformed;
      readonly source: TokenSource;
    };

const FORMATS: readonly (readonly [TokenKind, RegExp])[] = [
  ["app", /^kpl_live_[0-9a-f]{64}$/u],
  ["ci", /^kpl_ci_[0-9a-f]{64}$/u],
];
const OPERATOR_PREFIX = "kpl_op_";

/** The first of KOOPLA_TOKEN in the environment and in .env.local. */
export function tokenOf(
  env: Readonly<Record<string, string | undefined>>,
  envFile: Readonly<Record<string, string | undefined>>,
): TokenRead {
  const fromEnv = present(env[TOKEN_VARIABLE]);
  const secret = fromEnv ?? present(envFile[TOKEN_VARIABLE]);
  if (secret === undefined) return { ok: false, problem: "missing" };
  const source: TokenSource = fromEnv === undefined ? "env_file" : "env";
  const kind = FORMATS.find(([, format]) => format.test(secret))?.[0];
  if (kind !== undefined) return { ok: true, secret, kind, source };
  return {
    ok: false,
    problem: secret.startsWith(OPERATOR_PREFIX) ? "operator" : "other",
    source,
  };
}

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}
