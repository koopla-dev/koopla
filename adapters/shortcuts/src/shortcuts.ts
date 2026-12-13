/**
 * The Shortcuts port: what the bridge asks of `/usr/bin/shortcuts`
 * (ADR-0039 §4.3, §6). The real one is thin; everything else is tested
 * against a fake.
 *
 * @module
 */
import type { Exec } from "./exec.js";

/** The CLI that ships with macOS 12 and later. */
export const shortcutsBinary = "/usr/bin/shortcuts";

/**
 * The type every output is asked for, text or JSON. `shortcuts run` writes no
 * output file for `public.utf8-plain-text`, and none for `public.json` when
 * the shortcut outputs text (macOS 27.2.1); `public.plain-text` writes text as
 * it is and a dictionary as JSON.
 */
export const shortcutOutputType = "public.plain-text";

/** One shortcut on this Mac. */
export interface Shortcut {
  readonly name: string;
  /** Stays when the shortcut is edited, changes when another is made with its name. */
  readonly identifier: string;
}

export interface RunRequest {
  readonly identifier: string;
  /** A JSON file the shortcut reads with "Get Dictionary from Input". */
  readonly inputPath?: string;
  /** Where the shortcut's output is written, when it has any. */
  readonly outputPath?: string;
  /** The type the output is written as, in Universal Type Identifier format. */
  readonly outputType?: string;
}

/** How a run ended. Anything but `done` is "maybe ran" (ADR-0039 §6). */
export type RunOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "failed"; readonly code: number | undefined }
  /** The signal aborted it: the deadline, or the hub hanging up. */
  | { readonly kind: "aborted" };

export interface Shortcuts {
  /**
   * @throws {Error} when the list can't be read.
   */
  list(): Promise<readonly Shortcut[]>;
  /**
   * Runs one shortcut. Aborting `signal` sends SIGTERM, then SIGKILL.
   *
   * @throws {Error} when the program can't be started.
   */
  run(request: RunRequest, signal: AbortSignal): Promise<RunOutcome>;
}

/** The real port, over `/usr/bin/shortcuts`. */
export function macShortcuts(exec: Exec): Shortcuts {
  return {
    async list() {
      const result = await exec(shortcutsBinary, [
        "list",
        "--show-identifiers",
      ]);
      if (result.code !== 0) {
        throw new Error(
          `shortcuts list failed${result.code === undefined ? "" : ` with exit ${String(result.code)}`}: ${result.stderr.trim()}`,
        );
      }
      return parseList(result.stdout);
    },
    async run(request, signal) {
      const result = await exec(
        shortcutsBinary,
        [
          "run",
          request.identifier,
          ...(request.inputPath === undefined
            ? []
            : ["--input-path", request.inputPath]),
          ...(request.outputPath === undefined
            ? []
            : ["--output-path", request.outputPath]),
          ...(request.outputType === undefined
            ? []
            : ["--output-type", request.outputType]),
        ],
        { signal },
      );
      if (result.aborted) {
        return { kind: "aborted" };
      }
      return result.code === 0
        ? { kind: "done" }
        : { kind: "failed", code: result.code };
    },
  };
}

const line =
  /^(.*) \(([0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12})\)$/;

/** The lines of `shortcuts list --show-identifiers`: `Name (IDENTIFIER)`. */
export function parseList(text: string): Shortcut[] {
  return text.split("\n").flatMap((raw) => {
    const match = line.exec(raw.replace(/\r$/, ""));
    return match?.[1] === undefined || match[2] === undefined
      ? []
      : [{ name: match[1], identifier: match[2].toUpperCase() }];
  });
}
