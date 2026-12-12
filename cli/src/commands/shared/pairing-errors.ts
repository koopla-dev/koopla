// The errors of pairing an app with its koopla.json (ADR-0016 §8), with the
// copy of spec cli-pair §3 and §6: pair's, and koopla dev's when it pairs
// (ADR-0033 §4). Command folders don't import each other, so they live here.
import type { CheckProblem } from "@koopla/spec/types";
import { CliError, t } from "../../kit/index.js";
import {
  ManifestInvalidError,
  ManifestYamlError,
  type Unreadable,
} from "../../manifest/index.js";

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
