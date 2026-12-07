// koopla test's own errors (ADR-0021 §5), with the copy of spec cli-test §3
// and §6. Each builds its copy from facts. No token value is ever printed:
// only a known prefix.
import type { CheckProblem } from "@koopla/spec/types";
import { CliError, t, type Try } from "../../kit/index.js";
import {
  ManifestInvalidError,
  ManifestYamlError,
  type Unreadable,
} from "../../manifest/index.js";
import type { Malformed, TokenKind, TokenSource } from "./token.js";

export const DOCS = "https://koopla.dev/docs/contracts";

const WHERE: Readonly<Record<TokenSource, string>> = {
  env: "the environment",
  env_file: ".env.local",
};

const PAIR: Try = {
  label: "on your laptop, pair this app",
  command: t.koopla("pair"),
};

const testAgain = (label: string): Try => ({
  label,
  command: t.koopla("test"),
});

export class ManifestMissingError extends CliError {
  readonly code = "E-MANIFEST-MISSING";
  constructor() {
    super({
      title: "No koopla.json in this folder",
      why: "test checks this app's koopla.json, so it runs in the app's root.",
      tries: [
        { label: "describe this app first", command: t.koopla("init") },
        {
          label: "in CI, set the step's working-directory to the app's folder",
        },
      ],
    });
  }
}

/** An app with only koopla.yaml. */
export function yamlManifest(file: string): ManifestYamlError {
  return new ManifestYamlError(file, {
    title: `This app has ${file}, and test checks koopla.json`,
    why: "The SDK publishes koopla.json only.",
    tries: [testAgain("convert it to koopla.json, then")],
  });
}

/** A koopla.json that isn't JSON or fails the checker. Nothing is sent. */
export function unreadableManifest(
  unreadable: Unreadable,
): ManifestInvalidError {
  return new ManifestInvalidError(unreadable, {
    why: "Nothing was sent to the hub.",
    tries: [testAgain("fix it, then")],
  });
}

/** The hub refused koopla.json: manifest_invalid. */
export function refusedManifest(
  problems: readonly CheckProblem[],
): ManifestInvalidError {
  return new ManifestInvalidError(
    { kind: "invalid", problems },
    {
      title: "The hub refused koopla.json",
      why: "It doesn't pass the hub's manifest check.",
      tries: [testAgain("fix it, then")],
    },
  );
}

export class TokenMissingError extends CliError {
  readonly code = "E-TOKEN-MISSING";
  /** app: koopla.json's app. */
  constructor(app: string) {
    super({
      title: `No token to check ${app} with`,
      why: "test sends koopla.json to the hub with this app's token or its CI token. Set KOOPLA_TOKEN in the environment or in .env.local.",
      tries: [
        PAIR,
        {
          label: "in CI, store a CI token as the secret KOOPLA_TOKEN",
          command: t.link(DOCS),
        },
      ],
    });
  }
}

export class TokenInvalidError extends CliError {
  readonly code = "E-TOKEN-INVALID";
  /**
   * A KOOPLA_TOKEN that isn't an app or CI token, by what it looks like, or
   * one the hub refused. app: koopla.json's app.
   */
  constructor(
    app: string,
    why:
      | {
          readonly kind: "malformed";
          readonly looks: Malformed;
          readonly source: TokenSource;
        }
      | {
          readonly kind: "refused";
          readonly token: TokenKind;
          readonly source: TokenSource;
          readonly hub: string;
        },
  ) {
    const where = WHERE[why.source];
    super(
      why.kind === "refused"
        ? {
            title: ["The hub at ", why.hub, " doesn't accept this token"],
            why: `It may have been revoked. KOOPLA_TOKEN comes from ${where}.`,
            tries: [
              why.token === "ci"
                ? {
                    label: `create a new CI token for ${app} and update the secret`,
                    command: t.link(DOCS),
                  }
                : { label: "pair again", command: t.koopla("pair") },
            ],
            details: { hub: why.hub, source: why.source, token: why.token },
          }
        : {
            title: "KOOPLA_TOKEN isn't an app or CI token",
            why: `${
              why.looks === "operator"
                ? `The one in ${where} looks like the operator token (kpl_op_).`
                : `The one in ${where} doesn't look like a Koopla token.`
            } test takes the app's token (kpl_live_) or a CI token (kpl_ci_).`,
            tries: [PAIR, { label: `in CI, set it to ${app}'s CI token` }],
            details: { source: why.source, looks_like: why.looks },
          },
    );
  }
}

export class TokenOtherAppError extends CliError {
  readonly code = "E-TOKEN-OTHER-APP";
  /** app: koopla.json's app; other: the app the hub says the token is for. */
  constructor(app: string, other: string | undefined, source: TokenSource) {
    super({
      title: `KOOPLA_TOKEN belongs to another app, not ${app}`,
      why: `A token checks only its own app's contract. KOOPLA_TOKEN comes from ${WHERE[source]}.`,
      tries: [
        { label: `run it in ${app}'s folder with ${app}'s token` },
        { label: "in a monorepo, give each app its own CI token" },
      ],
      details: { source, ...(other === undefined ? {} : { app: other }) },
    });
  }
}

export class ScopeMissingError extends CliError {
  readonly code = "E-SCOPE-MISSING";
  /** scope: the scope the hub names, contracts:check. */
  constructor(scope: string, source: TokenSource) {
    super({
      title: "This token can't check contracts",
      why: `It has neither contracts:check nor contracts:publish. KOOPLA_TOKEN comes from ${WHERE[source]}.`,
      tries: [
        { label: "in CI, use a CI token", command: t.link(DOCS) },
        {
          label:
            "on your laptop, pair with a code that grants contracts:publish",
          command: t.koopla("pair"),
        },
      ],
      details: { scope, source },
    });
  }
}

/** The facts a version conflict is worded from (spec §3). */
export interface Conflict {
  readonly hub: string;
  readonly app: string;
  readonly version: string;
  /** The version to set, or null when any bump will do. */
  readonly next: string | null;
}

export class VersionConflictError extends CliError {
  readonly code = "E-VERSION-CONFLICT";
  constructor(conflict: Conflict) {
    super({
      title: conflictTitle(conflict),
      why: "A published version can't change: the deploy would get version_conflict.",
      tries: [
        testAgain(
          conflict.next === null
            ? "bump version in koopla.json, then"
            : `set version to ${conflict.next} in koopla.json, then`,
        ),
      ],
      details: {
        app: conflict.app,
        version: conflict.version,
        next_version: conflict.next,
      },
    });
  }
}

/** "hub.local already has budget@3.1.0, and it's different" (spec §1.7, §3). */
export function conflictTitle(conflict: Conflict) {
  return [
    conflict.hub,
    " already has ",
    t.subject(`${conflict.app}@${conflict.version}`),
    ", and it's different",
  ];
}
