// pair's own errors (ADR-0016 §8), one class per code, with the copy of spec
// cli-pair §3 and §6. Each builds its copy from facts.
import type { CheckProblem, PausedRule } from "@koopla/spec/types";
import { PIPED_TOKEN } from "../../hub/index.js";
import {
  BadArgumentError,
  CliError,
  count,
  shellQuote,
  t,
  type JsonObject,
  type ListGroup,
  type Span,
  type Text,
  type Try,
} from "../../kit/index.js";
import {
  ManifestInvalidError,
  ManifestYamlError,
  type Unreadable,
} from "../../manifest/index.js";
import { findingField, findingReason, findingUse } from "./copy.js";
import type { BearerProblem } from "./bearer.js";
import type { ServerProblem } from "./server.js";

export class ManifestMissingError extends CliError {
  readonly code = "E-MANIFEST-MISSING";
  constructor() {
    super({
      title: "No koopla.json in this folder",
      why: "pair publishes this app's koopla.json, so it runs in the app's root.",
      tries: [{ label: "describe this app first", command: t.koopla("init") }],
    });
  }
}

export class EnvFileTrackedError extends CliError {
  readonly code = "E-ENV-FILE-TRACKED";
  constructor(file: string) {
    super({
      title: ["Git tracks ", file, ", so the token would be committed"],
      why: "pair won't write a secret to a tracked file. The code isn't spent.",
      tries: [
        {
          label: "stop tracking it",
          command: t.command(`git rm --cached ${file}`),
        },
        { label: "then", command: t.koopla("pair") },
      ],
      details: { file },
    });
  }
}

/** Why a file can't be written, found before the exchange. */
export type Unwritable =
  "read-only" | "folder" | "not-a-file" | "folder-read-only";

const UNWRITABLE: Record<Unwritable, string> = {
  "read-only": "It's read-only.",
  folder: "It's a folder.",
  "not-a-file": "It isn't a regular file.",
  "folder-read-only": "This folder is read-only.",
};

export class FileUnwritableError extends CliError {
  readonly code = "E-FILE-UNWRITABLE";
  /**
   * Before the exchange, with the reason found; after it, with the new
   * token's prefix to revoke. The secret itself is never printed.
   */
  constructor(
    file: string,
    when:
      | { readonly spent: false; readonly reason: Unwritable }
      | { readonly spent: true; readonly prefix: string },
    options?: ErrorOptions,
  ) {
    super(
      when.spent
        ? {
            title: ["Can't write ", file, ", and the code is spent"],
            why: `The new token ${when.prefix} exists, but isn't saved anywhere.`,
            tries: [
              { label: `revoke ${when.prefix} in Settings › Pairing` },
              {
                label: "fix the file, then pair with a new code",
                command: t.koopla("pair"),
              },
            ],
            details: { file, spent: true, token_prefix: when.prefix },
          }
        : {
            title: ["Can't write ", file],
            why: `${UNWRITABLE[when.reason]} The code isn't spent.`,
            tries: [
              {
                label: "fix its permissions, then",
                command: t.koopla("pair"),
              },
            ],
            details: { file, spent: false, reason: when.reason },
          },
      options,
    );
  }
}

export class RulesIncompatibleError extends CliError {
  readonly code = "E-RULES-INCOMPATIBLE";
  /**
   * using: how many rules use the app; paused: the rules the hub paused,
   * as it reports them (ADR-0022 §3); rulesApply: whether koopla rules
   * apply exists yet; mcp: the app is an MCP server, whose tools are its
   * contract and whose versions the hub picks (ADR-0025 §5).
   */
  constructor(
    app: string,
    version: string,
    using: number,
    paused: readonly PausedRule[],
    rulesApply: boolean,
    mcp = false,
  ) {
    const n = paused.length;
    const width = Math.min(
      Math.max(
        ...paused.flatMap((r) => r.findings.map((f) => findingField(f).length)),
      ) + 2,
      32,
    );
    const fit = n === 1 ? "the rule" : "the rules";
    const tries: Try[] = [
      ...(rulesApply
        ? [
            {
              label: `change ${n === 1 ? "the rule" : "them"}, then`,
              command: t.koopla("rules", "apply"),
            },
          ]
        : []),
      {
        label: `${rulesApply ? "or " : ""}${
          mcp
            ? `put back what ${n === 1 ? "it uses" : "they use"} in ${app}'s tools, on the server`
            : `make ${app}'s contract fit ${fit} again, and bump its version`
        }`,
      },
    ];
    super({
      title: `${app}@${version} ${breaks(n, using)}`,
      why:
        n === 1
          ? `${app} is paired, and the hub paused the rule. Its events are held for up to 72 hours. It resumes when the rule is updated or ${app} restores what it uses.`
          : `${app} is paired, and the hub paused the rules. Their events are held for up to 72 hours. Each resumes when it is updated or ${app} restores what it uses.`,
      groups: paused.map((rule): ListGroup => ({
        title: [
          t.subject(rule.rule),
          "   ",
          t.detail(rule.on),
          " ",
          t.symbol("flowsTo"),
          " ",
          t.detail(rule.call),
        ],
        items: rule.findings.map((finding): Text => {
          const use = findingUse(finding, rule.rule);
          return [
            findingField(finding).padEnd(width),
            ...findingReason(finding.reason),
            ...(use === undefined ? [] : [t.detail(use)]),
          ];
        }),
      })),
      tries,
      details: { paused: paused.map(pausedJson) },
    });
  }
}

/** A paused rule as the hub reports it, unchanged, for --json (§3). */
export function pausedJson(rule: PausedRule): JsonObject {
  return {
    rule: rule.rule,
    on: rule.on,
    call: rule.call,
    findings: rule.findings.map((f) => ({
      code: f.code,
      effect: f.effect,
      at: f.at,
      path: [...f.path],
      reason: f.reason,
      rules: f.rules.map((r) => ({ rule: r.rule, fields: [...r.fields] })),
    })),
  };
}

/** "breaks 1 rule that uses it", "breaks 3 of the 5 rules that use it". */
function breaks(n: number, using: number): string {
  if (n === 1) return "breaks 1 rule that uses it";
  if (n < using)
    return `breaks ${String(n)} of the ${String(using)} rules that use it`;
  return `breaks all ${count(n, "rule")} that use it`;
}

/** pair's copy for a koopla.json it can't read. Nothing is sent. */
export function unreadableManifest(
  unreadable: Unreadable,
): ManifestInvalidError {
  return new ManifestInvalidError(unreadable, {
    why: "pair publishes this app's koopla.json, so it has to be valid. Nothing was sent.",
    tries: [{ label: "fix it, then", command: t.koopla("pair") }],
  });
}

/** pair's copy for an app with only koopla.yaml. */
export function yamlManifest(file: string): ManifestYamlError {
  return new ManifestYamlError(file, {
    title: `This app has ${file}, and pair publishes koopla.json`,
    why: "The SDK reads koopla.json only.",
    tries: [
      { label: "convert it to koopla.json, then", command: t.koopla("pair") },
    ],
  });
}

/** The hub refused koopla.json: manifest_invalid, the code unspent. */
export function refusedManifest(
  problems: readonly CheckProblem[],
  pairingCode: string,
): ManifestInvalidError {
  return new ManifestInvalidError(
    { kind: "invalid", problems },
    {
      title: "The hub refused koopla.json",
      why: "The code isn't spent.",
      tries: [
        {
          label: "fix it, then",
          command: t.koopla("pair", "--code", pairingCode),
        },
      ],
    },
  );
}

const SERVER_WHY: Record<ServerProblem, string> = {
  scheme: "Use the http:// or https:// address it serves streamable HTTP at.",
  credentials:
    "Use an http:// or https:// address, with no user name or password.",
  fragment: "Use an http:// or https:// address, with no fragment.",
};

const helpTry: Try = {
  label: "see its arguments and flags",
  command: t.koopla("pair", "--help"),
};

/**
 * --mcp that isn't an address the hub can pair (spec cli-pair §9.4). An
 * E-BAD-ARGUMENT whose try, for anything but a URL, points a stdio
 * server at the hub's MCP config (ADR-0025 §2).
 */
export class ServerAddressError extends CliError {
  readonly code = "E-BAD-ARGUMENT";
  constructor(value: string, problem: ServerProblem) {
    super({
      title: [t.subject("--mcp"), " ", value, " isn't an MCP server's address"],
      why: SERVER_WHY[problem],
      tries: [
        ...(problem === "scheme"
          ? [
              {
                label: "stdio servers go in the hub's MCP config",
                command: t.command("koopla-hub --mcp-config mcp.json"),
              },
            ]
          : []),
        helpTry,
      ],
      details: { argument: "--mcp", problem },
    });
  }
}

/** What an app id looks like, as advice after an invalid one. */
export const APP_ID_ADVICE =
  "use lowercase letters, digits and hyphens, starting with a letter";

/** --app that isn't an app id (spec cli-pair §9.4). */
export function badApp(value: string): BadArgumentError {
  return new BadArgumentError(
    "--app",
    [value, " isn't an app id"],
    "pair",
    `${APP_ID_ADVICE.charAt(0).toUpperCase()}${APP_ID_ADVICE.slice(1)}.`,
  );
}

/** --app without --mcp: koopla.json names the app (spec cli-pair §9.4). */
export function appWithoutServer(): BadArgumentError {
  return new BadArgumentError(
    "--app",
    "only names an MCP server",
    "pair",
    "Use it with --mcp <url>. This app's id comes from its koopla.json.",
  );
}

/** --bearer-stdin without --mcp: an app's own pairing sends no token (§9.7.3). */
export function bearerWithoutServer(): BadArgumentError {
  return new BadArgumentError(
    "--bearer-stdin",
    "only goes with --mcp",
    "pair",
    "It reads an MCP server's bearer token. An app's own pairing sends none.",
  );
}

/** --oauth without --mcp: an app's own pairing needs no sign-in (§9.8.2). */
export function oauthWithoutServer(): BadArgumentError {
  return new BadArgumentError(
    "--oauth",
    "only goes with --mcp",
    "pair",
    "It signs the hub in to an MCP server. An app's own pairing needs no sign-in.",
  );
}

/** --oauth with --bearer-stdin: two ways in, and one is enough (§9.8.2). */
export function oauthWithBearer(): BadArgumentError {
  return new BadArgumentError(
    "--oauth",
    ["and ", t.subject("--bearer-stdin"), " don't go together"],
    "pair",
    "Each is a way for the hub to sign in to the server. Pick one.",
  );
}

/** What went wrong reading --bearer-stdin: nothing piped, or not a token. */
export type PipedProblem = "tty" | BearerProblem;

const PIPED: Record<
  PipedProblem,
  { readonly title: string; readonly why: string }
> = {
  tty: {
    title: "has nothing piped to it",
    why: "It reads the token from a pipe, so the token isn't typed where it shows. Nothing was sent.",
  },
  empty: { title: "read an empty token", why: "Nothing was sent." },
  prefixed: {
    title: 'read "Bearer " in front of the token',
    why: "Pipe the token alone. Nothing was sent.",
  },
  invalid: {
    title: "read something that isn't a bearer token",
    why: "A bearer token is 1 to 4,096 visible ASCII characters with no spaces. Nothing was sent.",
  },
  too_long: {
    title: "read something that isn't a bearer token",
    why: "A bearer token is 1 to 4,096 visible ASCII characters with no spaces. Nothing was sent.",
  },
};

/** The run's own --mcp, --app and --code, with placeholders for the rest. */
export interface PipedFacts {
  readonly server: string;
  readonly app: string | undefined;
  readonly code: string | undefined;
}

/**
 * --bearer-stdin that read no token the hub would take (spec cli-pair
 * §9.7.3). Local, before anything is sent, and never prints what it read.
 */
export class BearerStdinError extends CliError {
  readonly code = "E-BAD-ARGUMENT";
  constructor(facts: PipedFacts, problem: PipedProblem) {
    const { title, why } = PIPED[problem];
    super({
      title: [t.subject("--bearer-stdin"), " ", title],
      why,
      tries: [
        { label: "pipe it in", command: pipedPair(facts) },
        ...(problem === "tty"
          ? [
              {
                label:
                  "or leave out --bearer-stdin, and pair asks when the server needs a token",
              },
            ]
          : []),
      ],
      details: { argument: "--bearer-stdin", problem },
    });
  }
}

/**
 * printf %s "$MCP_TOKEN" | koopla pair --mcp <url> --app <id> --code <code>
 * --bearer-stdin, with the run's own values where it has them.
 */
function pipedPair(facts: PipedFacts): Span {
  const words = [
    "pair",
    "--mcp",
    shellQuote(facts.server),
    "--app",
    facts.app === undefined ? "<id>" : shellQuote(facts.app),
    "--code",
    facts.code === undefined ? "<code>" : shellQuote(facts.code),
    "--bearer-stdin",
  ];
  return { role: "koopla", text: words.join(" "), pipe: PIPED_TOKEN };
}
