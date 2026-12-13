/**
 * The handler of one action: the gates, then the shortcut, then its result
 * as an answer or an `ActionError` (ADR-0039 §4.3, §5.2, §6).
 *
 * @module
 */
import { ActionError, type Call } from "@koopla/sdk";
import { defaultTimeoutMs, type ActionConfig } from "./config.js";
import type { Gate } from "./gate.js";
import type { Scratch, ScratchDir } from "./scratch.js";
import type { Serial } from "./serial.js";
import {
  shortcutOutputType,
  type Shortcut,
  type Shortcuts,
} from "./shortcuts.js";

/** How long past the action's timeout a failed non-idempotent call waits: the hub gives up first. */
export const hubGraceMs = 1_000;

export interface HandlerDeps {
  readonly shortcuts: Shortcuts;
  readonly gate: Gate;
  readonly scratch: Scratch;
  readonly serial: Serial;
  readonly out: (line: string) => void;
  /** The widest action name, so a run's lines line up. */
  readonly width: number;
}

type Log = (glyph: string, status: string) => void;

/** One call of one action, with what every step of it needs. */
interface Invocation {
  readonly name: string;
  readonly action: ActionConfig;
  readonly input: unknown;
  readonly call: Call;
  readonly deps: HandlerDeps;
  readonly log: Log;
  /** Aborts at the call's deadline, or when the hub hangs up. */
  readonly stop: AbortSignal;
  /** When the call's deadline and the hub's grace are over, in ms since the epoch. */
  readonly giveUpAt: number;
}

/** A schema that is exactly `{ "type": "string" }`: the output is text, not JSON. */
export function isTextSchema(schema: unknown): boolean {
  return (
    typeof schema === "object" &&
    schema !== null &&
    Object.keys(schema).length === 1 &&
    (schema as { type?: unknown }).type === "string"
  );
}

/** The handler for one action of the config. */
export function handler(
  name: string,
  action: ActionConfig,
  deps: HandlerDeps,
): (input: unknown, call: Call) => Promise<unknown> {
  const timeoutMs = action.timeoutMs ?? defaultTimeoutMs;
  return async (input, call) => {
    const arrived = Date.now();
    const log: Log = (glyph, status) => {
      // Never the input or the output (ADR-0039 §6).
      deps.out(
        `${glyph} ${name.padEnd(deps.width)}  ${call.rule ?? "-"}  ${status}  ${call.id}`,
      );
    };
    // The deadline counts from the call's arrival, as the hub's does.
    const deadline = new AbortController();
    const timer = setTimeout(() => {
      deadline.abort();
    }, timeoutMs);
    const invocation: Invocation = {
      name,
      action,
      input,
      call,
      deps,
      log,
      stop: AbortSignal.any([call.signal, deadline.signal]),
      giveUpAt: arrived + timeoutMs + hubGraceMs,
    };
    try {
      const shortcut = await resolve(invocation);
      await consent(invocation, shortcut);
      return await deps.serial.run(() => invoke(invocation, shortcut));
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The shortcut an action names, with its identifier now (ADR-0039 §4.3). */
async function resolve({
  name,
  action,
  deps,
  log,
}: Invocation): Promise<Shortcut> {
  let listed;
  try {
    listed = await deps.shortcuts.list();
  } catch (error) {
    log("✕", "could not list shortcuts");
    throw new ActionError(
      500,
      `Shortcuts could not be read: ${message(error)}. Nothing has run.`,
    );
  }
  const found = listed.find((s) => s.name === action.shortcut);
  if (found === undefined) {
    log("✕", "shortcut not found");
    throw new ActionError(
      404,
      `There is no shortcut named ${action.shortcut} on this Mac. Nothing has run.`,
      { reason: "shortcut_missing", action: name },
    );
  }
  return found;
}

/** Asks the gate (ADR-0039 §5.2): passes on `run`, otherwise answers. */
async function consent(
  { name, call, deps, log }: Invocation,
  shortcut: Shortcut,
): Promise<void> {
  const { rule } = call;
  const data = { rule, action: name };
  const verdict = await deps.gate.check({ rule, action: name, shortcut });
  if (verdict === "pending") {
    log("!", "waiting for consent");
    throw new ActionError(
      503,
      `Waiting for the person at this Mac to decide whether rule ${rule ?? ""} may run ${shortcut.name}. Nothing has run.`,
      { reason: "consent_pending", ...data },
    );
  }
  if (verdict === "denied") {
    log("✕", "denied on this Mac");
    throw new ActionError(
      -32601,
      `This Mac doesn't let ${rule === undefined ? "a call with no rule" : `rule ${rule}`} run ${name}.`,
      { reason: "consent_denied", ...data },
    );
  }
}

/** Runs the shortcut with its input and reads its output (ADR-0039 §6). */
async function invoke(
  invocation: Invocation,
  shortcut: Shortcut,
): Promise<unknown> {
  const { name, action, input, call, deps, log, stop } = invocation;
  if (stop.aborted) {
    // Queued behind another shortcut until the deadline: nothing ran.
    log("!", "busy");
    throw new ActionError(
      503,
      "Another shortcut was still running. Nothing has run.",
      { reason: "bridge_busy", rule: call.rule, action: name },
    );
  }
  const text = isTextSchema(action.output);
  const dir =
    action.input === undefined && action.output === undefined
      ? undefined
      : await deps.scratch.open();
  try {
    if (dir !== undefined && action.input !== undefined) {
      await dir.writeInput(JSON.stringify(input));
    }
    const outcome = await deps.shortcuts
      .run(
        {
          identifier: shortcut.identifier,
          ...(dir !== undefined && action.input !== undefined
            ? { inputPath: dir.inputPath }
            : {}),
          ...(dir !== undefined && action.output !== undefined
            ? {
                outputPath: dir.outputPath,
                outputType: shortcutOutputType,
              }
            : {}),
        },
        stop,
      )
      .catch((error: unknown) => {
        log("✕", "could not start");
        throw new ActionError(
          500,
          `Shortcuts could not start ${shortcut.name}: ${message(error)}. Nothing has run.`,
        );
      });
    if (outcome.kind === "done") {
      const result = await output(dir, invocation, text);
      log("✓", shortcut.name);
      return result;
    }
    if (call.signal.aborted) {
      throw new ActionError(500, "The hub hung up.");
    }
    return await maybeRan(invocation, shortcut, outcome);
  } finally {
    await dir?.remove();
  }
}

/**
 * A shortcut that failed or ran out of time maybe ran, since it can fail
 * halfway. An idempotent action answers an error, which the hub retries. A
 * non-idempotent one is not answered until the hub has given up, so the hub
 * records its own timeout and never retries it.
 */
async function maybeRan(
  { name, action, call, log, giveUpAt }: Invocation,
  shortcut: Shortcut,
  outcome: { kind: "failed"; code: number | undefined } | { kind: "aborted" },
): Promise<never> {
  const how =
    outcome.kind === "failed"
      ? `failed${outcome.code === undefined ? "" : ` (exit ${String(outcome.code)})`}`
      : "timed out";
  if (action.idempotent === true) {
    log("✕", how);
  } else {
    log("!", `${how}, not retried`);
    await until(giveUpAt, call.signal);
  }
  throw new ActionError(
    500,
    `The shortcut ${shortcut.name} ${how}. It may have run partway.`,
    { rule: call.rule, action: name },
  );
}

/** What the shortcut wrote, as the action's output (ADR-0039 §6). */
async function output(
  dir: ScratchDir | undefined,
  { action, log }: Invocation,
  text: boolean,
): Promise<unknown> {
  if (dir === undefined || action.output === undefined) {
    return null;
  }
  const written = await dir.readOutput();
  if (written === undefined) {
    log("✕", "no output");
    throw new ActionError(502, "The shortcut gave no output.");
  }
  if (text) {
    return written.replace(/\n$/, "");
  }
  try {
    return JSON.parse(written) as unknown;
  } catch {
    log("✕", "output is not JSON");
    throw new ActionError(502, "The shortcut's output is not JSON.");
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Waits until `at` (a time in ms), or until the signal aborts. */
function until(at: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, at - Date.now()));
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
