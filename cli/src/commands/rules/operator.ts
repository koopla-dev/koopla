// The hub and the operator token (ADR-0017 §2). Nothing is asked: the hub
// comes from --hub, KOOPLA_HUB or localhost, and the token only from
// KOOPLA_OPERATOR_TOKEN, never from a flag.
import type { EnvFile } from "../../env-file.js";
import { candidateOf, type Candidate } from "../../hub/index.js";
import { BadArgumentError } from "../../kit/index.js";
import {
  OperatorTokenInvalidError,
  OperatorTokenMissingError,
  type TokenSource,
} from "./errors.js";

export const TOKEN_VARIABLE = "KOOPLA_OPERATOR_TOKEN";
const OPERATOR_TOKEN = /^kpl_op_[0-9a-f]{64}$/u;
const APP_TOKEN = "kpl_live_";

export interface Operator {
  readonly candidate: Candidate;
  readonly token: string;
  readonly tokenSource: TokenSource;
}

/**
 * The hub to use and the operator token, checked before any request.
 * command names the command whose help a bad --hub suggests.
 */
export function operatorOf(
  flag: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  envFile: EnvFile,
  command: string,
): Operator {
  const read = candidateOf({
    flag,
    env: env["KOOPLA_HUB"],
    envFile: envFile.values["KOOPLA_HUB"],
  });
  if (!read.ok)
    throw new BadArgumentError(
      read.name,
      [read.value, " isn't a hub address"],
      command,
      "Use http:// or https://.",
    );
  const fromEnv = present(env[TOKEN_VARIABLE]);
  const fromFile = present(envFile.values[TOKEN_VARIABLE]);
  const token = fromEnv ?? fromFile;
  if (token === undefined) throw new OperatorTokenMissingError();
  const tokenSource: TokenSource = fromEnv === undefined ? "env_file" : "env";
  if (!OPERATOR_TOKEN.test(token))
    throw new OperatorTokenInvalidError({
      kind: token.startsWith(APP_TOKEN) ? "app-token" : "other",
      source: tokenSource,
    });
  return { candidate: read.candidate, token, tokenSource };
}

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}
