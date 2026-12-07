// pair's own errors (ADR-0016 §8), one class per code, with the copy of spec
// cli-pair §3 and §6. Each builds its copy from facts.
import type { CheckProblem, PausedRule } from "@koopla/spec/types";
import {
  CliError,
  count,
  t,
  type JsonObject,
  type ListGroup,
  type Text,
  type Try,
} from "../../kit/index.js";
import {
  ManifestInvalidError,
  ManifestYamlError,
  type Unreadable,
} from "../../manifest/index.js";
import { findingField, findingReason, findingUse } from "./copy.js";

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
   * apply exists yet.
   */
  constructor(
    app: string,
    version: string,
    using: number,
    paused: readonly PausedRule[],
    rulesApply: boolean,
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
        label: `${rulesApply ? "or " : ""}make ${app}'s contract fit ${fit} again, and bump its version`,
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
