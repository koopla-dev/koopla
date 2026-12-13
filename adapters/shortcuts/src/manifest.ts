/**
 * The config → the manifest koopla.json holds, and what differs between that
 * and the file on disk (ADR-0039 §3). Pure.
 *
 * @module
 */
import { checkManifest } from "@koopla/spec/validate";
import { defaultTimeoutMs, type Config } from "./config.js";
import { BridgeError } from "./errors.js";

export type Manifest = Record<string, unknown>;

/** The version a new koopla.json starts at, as `koopla init` writes it. */
export const firstVersion = "0.1.0";

export type Built =
  | { readonly ok: true; readonly manifest: Manifest }
  | { readonly ok: false; readonly errors: readonly BridgeError[] };

/** What an action with no `input` takes, and no `output` gives. */
const noInput = { type: "object", additionalProperties: false };
const noOutput = { type: "null" };

/** Builds the manifest for a config, and checks it with the spec's checker. */
export function buildManifest(config: Config, version: string): Built {
  const actions = Object.fromEntries(
    Object.keys(config.actions)
      .sort()
      .map((name) => {
        const action = config.actions[name];
        return [
          name,
          {
            ...(action?.description === undefined
              ? {}
              : { description: action.description }),
            input: action?.input ?? noInput,
            output: action?.output ?? noOutput,
            ...(action?.idempotent === true ? { idempotent: true } : {}),
            timeoutMs: action?.timeoutMs ?? defaultTimeoutMs,
          },
        ];
      }),
  );
  const manifest: Manifest = {
    koopla: "0.1",
    app: config.app,
    version,
    ...(config.group === undefined ? {} : { group: config.group }),
    transport: { kind: "websocket" },
    actions: sortKeys(actions),
  };
  const checked = checkManifest(manifest);
  if (checked.ok) {
    return { ok: true, manifest };
  }
  return {
    ok: false,
    errors: checked.problems.map((problem) => {
      const action = /^\/actions\/([^/]+)/.exec(problem.at)?.[1];
      return new BridgeError(
        "manifest_invalid",
        `${problem.at}: ${problem.message}`,
        action,
      );
    }),
  };
}

/** The canonical text of a value: members in alphabetical order. */
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

/**
 * What differs between the manifest the config gives and the one in
 * koopla.json, ignoring `version`: each action by name, then the other
 * members. Empty when they are the same.
 */
export function differences(expected: Manifest, actual: Manifest): string[] {
  const found: string[] = [];
  const want = members(expected["actions"]);
  const have = members(actual["actions"]);
  for (const name of [...new Set([...want.keys(), ...have.keys()])].sort()) {
    if (canonical(want.get(name)) !== canonical(have.get(name))) {
      found.push(name);
    }
  }
  const others = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of [...others].sort()) {
    if (key === "actions" || key === "version") continue;
    if (canonical(expected[key]) !== canonical(actual[key])) {
      found.push(key);
    }
  }
  return found;
}

function members(value: unknown): Map<string, unknown> {
  return new Map(isObject(value) ? Object.entries(value) : []);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Copies a value with the members of every object in alphabetical order. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (!isObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
}
