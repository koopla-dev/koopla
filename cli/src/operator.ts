// The hub and the operator token (ADR-0017 §2, ADR-0019 §5), for every
// command the operator runs: rules apply, rules rollback and audit verify.
// Nothing is asked: the hub comes from --hub, KOOPLA_HUB or localhost, and
// the token from KOOPLA_OPERATOR_TOKEN, never from a flag, or on the local
// daemon from its operator-token file (ADR-0032 §7).
import {
  localDaemon,
  type DaemonHost,
  type LocalDaemon,
} from "./daemon/index.js";
import { readEnvFile, type EnvFile } from "./env-file.js";
import {
  candidateOf,
  hostOf,
  isLoopback,
  TokenRefusedError,
  type Candidate,
} from "./hub/index.js";
import {
  BadArgumentError,
  CliError,
  t,
  type Ui,
  type Warning,
} from "./kit/index.js";

export const TOKEN_VARIABLE = "KOOPLA_OPERATOR_TOKEN";
/** The operator's token, or a member's: both work as the hub's bearer (ADR-0038 §2). */
const OPERATOR_TOKEN = /^kpl_(?:op|mem)_[0-9a-f]{64}$/u;
const APP_TOKEN = "kpl_live_";

/** Where the operator token came from. */
export type TokenSource = "env" | "env_file" | "daemon";

export interface Operator {
  readonly candidate: Candidate;
  readonly token: string;
  readonly tokenSource: TokenSource;
}

/**
 * operatorOf, with .env.local read from the working directory and the local
 * daemon looked for.
 */
export async function operatorFor(
  host: DaemonHost & { readonly cwd: string },
  flag: string | undefined,
  command: string,
  job?: string,
): Promise<Operator> {
  const envFile = await readEnvFile(host.cwd);
  return operatorOf(
    flag,
    host.env,
    envFile,
    command,
    job,
    await localDaemon(host),
  );
}

/**
 * The hub to use and the operator token, checked before any request.
 * command names the command whose help a bad --hub suggests. The token
 * comes from the environment, then .env.local, then the local daemon's
 * file when the hub is the daemon.
 */
export function operatorOf(
  flag: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  envFile: EnvFile,
  command: string,
  /** What only the operator can do, for E-OPERATOR-TOKEN-MISSING's why. */
  job?: string,
  daemon?: LocalDaemon,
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
  const fromDaemon =
    daemon?.serves(read.candidate.hub) === true ? daemon.token : undefined;
  const token = fromEnv ?? fromFile ?? fromDaemon;
  if (token === undefined) throw new OperatorTokenMissingError(job);
  const tokenSource: TokenSource =
    fromEnv !== undefined
      ? "env"
      : fromFile !== undefined
        ? "env_file"
        : "daemon";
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

/** Runs a request, turning a refused token into its error (cli-rules §2). */
export async function asOperator<T>(
  operator: { readonly hub: string; readonly tokenSource: TokenSource },
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TokenRefusedError)
      throw new OperatorTokenInvalidError({
        kind: "refused",
        source: operator.tokenSource,
        hub: operator.hub,
      });
    throw error;
  }
}

/** W-PLAIN-HTTP when the token would cross a network in the clear. */
export function warnPlainHttp(ui: Ui, hub: string): void {
  if (new URL(hub).protocol === "http:" && !isLoopback(hub))
    ui.warn(plainHttpWarning(hub));
}

/** W-PLAIN-HTTP for the operator token (spec cli-rules §3.2). */
export function plainHttpWarning(hub: string): Warning {
  return {
    code: "W-PLAIN-HTTP",
    message: "The operator token will cross the network unencrypted",
    context: [`plain HTTP to ${hostOf(hub)}`],
    fix: "Fine on a network you trust. Otherwise serve the hub over HTTPS first.",
    details: { hub },
  };
}

const WHERE: Readonly<Record<TokenSource, string>> = {
  env: "the environment",
  env_file: ".env.local",
  daemon: "the local hub's operator-token file",
};

const RESET = {
  label: "lost it? reset it",
  command: t.command("koopla-hub --reset-operator-token"),
};

export class OperatorTokenMissingError extends CliError {
  readonly code = "E-OPERATOR-TOKEN-MISSING";
  constructor(job = "change a hub's rules") {
    super({
      title: "No operator token",
      why: `Only the operator can ${job}. Set KOOPLA_OPERATOR_TOKEN in the environment or in .env.local.`,
      tries: [
        { label: "find it where the hub first started: it prints it once" },
        RESET,
        { label: "in CI, store it as a secret named KOOPLA_OPERATOR_TOKEN" },
      ],
    });
  }
}

export class OperatorTokenInvalidError extends CliError {
  readonly code = "E-OPERATOR-TOKEN-INVALID";
  /**
   * A token that isn't an operator token, by what it looks like, or one the
   * hub refused. Neither prints more of the token than a known prefix.
   */
  constructor(
    why:
      | { readonly kind: "app-token" | "other"; readonly source: TokenSource }
      | {
          readonly kind: "refused";
          readonly source: TokenSource;
          readonly hub: string;
        },
  ) {
    const where = WHERE[why.source];
    super(
      why.kind === "refused" && why.source === "daemon"
        ? {
            title: "The local hub doesn't accept its operator-token file",
            why: "The file holds an older token, as after koopla-hub --reset-operator-token. Starting the local hub writes the current one.",
            tries: [
              {
                label: "restart it to renew the file",
                command: t.koopla("daemon", "start"),
              },
            ],
            details: { hub: why.hub, source: why.source },
          }
        : why.kind === "refused"
          ? {
              title: [
                "The hub at ",
                why.hub,
                " doesn't accept this operator token",
              ],
              why: `It may have been reset. KOOPLA_OPERATOR_TOKEN comes from ${where}.`,
              tries: [
                { label: "set it to the hub's current operator token" },
                RESET,
              ],
              details: { hub: why.hub, source: why.source },
            }
          : {
              title: "KOOPLA_OPERATOR_TOKEN isn't an operator token",
              why:
                why.kind === "app-token"
                  ? `The one in ${where} looks like an app's token (kpl_live_). Operator tokens start with kpl_op_.`
                  : `The one in ${where} doesn't look like a Koopla token. Operator tokens start with kpl_op_.`,
              tries: [
                {
                  label:
                    "set it to the token the hub printed when it first started",
                },
              ],
              details: { source: why.source, looks_like: why.kind },
            },
    );
  }
}
