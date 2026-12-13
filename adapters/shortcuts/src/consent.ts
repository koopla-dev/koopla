/**
 * The decision store: what the person at this Mac has said about each rule
 * (ADR-0039 §5.1, §5.4). Pure over a `Files` port rooted at the Koopla home.
 *
 * @module
 */
import { Ajv2020 } from "ajv/dist/2020.js";
import { BridgeError } from "./errors.js";
import type { Files } from "./files.js";

/** Where the decisions are, relative to the Koopla home. */
export const consentFile = "bridges/consent.json";

/**
 * What a decision is about: this rule may run this shortcut. The shortcut is
 * its identifier, so a different shortcut made under the same name asks again.
 * The rule's revision is not part of it: edits go through review in git.
 */
export interface ConsentKey {
  /** The hub's URL as `KOOPLA_HUB` gives it. */
  readonly hub: string;
  readonly app: string;
  readonly rule: string;
  readonly action: string;
  readonly shortcut: string;
}

export type Decision = "allow" | "deny";

/** One decision as the file holds it. */
export interface Entry extends ConsentKey {
  /** The shortcut's name when it was decided, for `consent list`. */
  readonly name?: string;
  readonly decision: Decision;
  readonly decidedAt: string;
  readonly via: "dialog" | "terminal";
}

interface ConsentFile {
  readonly version: 1;
  readonly decisions: readonly Entry[];
}

const validate = new Ajv2020({
  allErrors: true,
  strict: false,
}).compile<ConsentFile>({
  type: "object",
  required: ["version", "decisions"],
  properties: {
    version: { const: 1 },
    decisions: {
      type: "array",
      items: {
        type: "object",
        required: [
          "hub",
          "app",
          "rule",
          "action",
          "shortcut",
          "decision",
          "decidedAt",
          "via",
        ],
        properties: {
          hub: { type: "string" },
          app: { type: "string" },
          rule: { type: "string" },
          action: { type: "string" },
          shortcut: { type: "string" },
          name: { type: "string" },
          decision: { enum: ["allow", "deny"] },
          decidedAt: { type: "string" },
          via: { enum: ["dialog", "terminal"] },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
});

/** The Koopla home: `KOOPLA_HOME`, else the macOS default (ADR-0032 §3). */
export function kooplaHome(
  env: Readonly<Record<string, string | undefined>>,
  homedir: string,
): string {
  const set = env["KOOPLA_HOME"];
  return set !== undefined && set !== ""
    ? set
    : `${homedir}/Library/Application Support/Koopla`;
}

const sameKey = (a: ConsentKey, b: ConsentKey): boolean =>
  a.hub === b.hub &&
  a.app === b.app &&
  a.rule === b.rule &&
  a.action === b.action &&
  a.shortcut === b.shortcut;

export class ConsentStore {
  /** Writes run one after another, so two answers never overwrite each other. */
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly files: Files,
    private readonly now: () => Date,
  ) {}

  /**
   * The decision for a key, or undefined when nobody has decided.
   *
   * @throws {BridgeError} `consent_invalid` when the file can't be read: a
   *   broken file is never "allowed".
   */
  async lookup(key: ConsentKey): Promise<Decision | undefined> {
    return (await this.entries()).find((entry) => sameKey(entry, key))
      ?.decision;
  }

  /** Every decision, in the order they were made. */
  async entries(): Promise<readonly Entry[]> {
    const text = await this.files.read(consentFile);
    if (text === undefined) {
      return [];
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw invalid(`it is not JSON: ${(error as Error).message}`);
    }
    if (!validate(value)) {
      const first = validate.errors?.[0];
      throw invalid(
        `${first?.instancePath === "" ? "/" : (first?.instancePath ?? "/")}: ${first?.message ?? "is not valid"}`,
      );
    }
    return value.decisions;
  }

  /** Records a decision, replacing an earlier one for the same key. */
  record(
    key: ConsentKey,
    decision: Decision,
    via: Entry["via"],
    name?: string,
  ): Promise<void> {
    return this.change((entries) => [
      ...entries.filter((entry) => !sameKey(entry, key)),
      {
        ...key,
        ...(name === undefined ? {} : { name }),
        decision,
        decidedAt: this.now().toISOString(),
        via,
      },
    ]);
  }

  /**
   * Removes every decision for a rule's action, whichever shortcut it was
   * about, so the next call asks again.
   *
   * @returns how many it removed.
   */
  async revoke(match: Omit<ConsentKey, "shortcut">): Promise<number> {
    let removed = 0;
    await this.change((entries) =>
      entries.filter((entry) => {
        const same =
          entry.hub === match.hub &&
          entry.app === match.app &&
          entry.rule === match.rule &&
          entry.action === match.action;
        removed += same ? 1 : 0;
        return !same;
      }),
    );
    return removed;
  }

  private change(
    update: (entries: readonly Entry[]) => readonly Entry[],
  ): Promise<void> {
    const next = this.writing.then(async () => {
      const decisions = update(await this.entries());
      const file: ConsentFile = { version: 1, decisions };
      await this.files.write(consentFile, `${JSON.stringify(file, null, 2)}\n`);
    });
    this.writing = next.catch(() => undefined);
    return next;
  }
}

function invalid(reason: string): BridgeError {
  return new BridgeError(
    "consent_invalid",
    `${consentFile} in the Koopla home can't be read (${reason}). Nothing is allowed until it is fixed or removed.`,
  );
}
