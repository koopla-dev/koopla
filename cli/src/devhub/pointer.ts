// The pointer file, <Koopla home>/dev-hub.json (ADR-0033 §3): which dev hub
// is running, who owns it and where its session folder is. Only the CLI
// writes and reads it, so it is a type here, not a spec definition. The
// exclusive create is what makes two koopla dev started at once agree.
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathOf, type DaemonPlatform } from "../daemon/index.js";

export const POINTER_FILE = "dev-hub.json";

/** Readable by its owner only, as the files beside it. */
export const POINTER_MODE = 0o600;

export interface DevHubPointer {
  /** The owning koopla dev's pid. */
  readonly pid: number;
  /** Its session folder: the hub's --home. */
  readonly home: string;
  /** The folder it was started in. */
  readonly startedIn: string;
}

export type PointerRead =
  | { readonly kind: "missing" }
  /** text isn't a pointer: half written, or not koopla's. */
  | { readonly kind: "invalid"; readonly text: string }
  | {
      readonly kind: "found";
      readonly pointer: DevHubPointer;
      readonly text: string;
    };

/** dev-hub.json in the Koopla home (ADR-0032 §3). */
export function pointerPath(platform: DaemonPlatform, home: string): string {
  return pathOf(platform).join(home, POINTER_FILE);
}

/**
 * Creates the pointer, and its folder when missing, with an exclusive
 * create: false when a pointer is already there.
 */
export async function createPointer(
  file: string,
  pointer: DevHubPointer,
): Promise<boolean> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const { pid, home, startedIn } = pointer;
  try {
    await writeFile(
      file,
      `${JSON.stringify({ pid, home, startedIn }, null, 2)}\n`,
      { encoding: "utf8", flag: "wx", mode: POINTER_MODE },
    );
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw error;
  }
}

export async function readPointer(file: string): Promise<PointerRead> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { kind: "missing" };
    throw error;
  }
  const pointer = parsePointer(text);
  return pointer === undefined
    ? { kind: "invalid", text }
    : { kind: "found", pointer, text };
}

/**
 * Deletes the pointer when it is still the one given: the pid it names, or
 * its exact text. False when it is gone or is another one, which a second
 * koopla dev may have written meanwhile.
 */
export async function deletePointer(
  file: string,
  which: { readonly pid: number } | { readonly text: string },
): Promise<boolean> {
  const read = await readPointer(file);
  if (read.kind === "missing") return false;
  const same =
    "pid" in which
      ? read.kind === "found" && read.pointer.pid === which.pid
      : read.text === which.text;
  if (!same) return false;
  try {
    await unlink(file);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

function parsePointer(text: string): DevHubPointer | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;
  const { pid, home, startedIn } = body as Record<string, unknown>;
  if (
    typeof pid !== "number" ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof home !== "string" ||
    home === "" ||
    typeof startedIn !== "string"
  )
    return undefined;
  return { pid, home, startedIn };
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : undefined;
}
