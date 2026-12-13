// The Python scan's document → ADR-0014's candidates and entries (ADR-0033
// §12). cli/python/koopla_scan prints it in the app's own Python, and
// commands/init runs it, so this file runs no process: it checks the
// document, names routes with names.ts, and builds what merge takes.
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { JsonObject, JsonValue } from "../kit/index.js";
import type {
  ActionCandidate,
  EventCandidate,
  GapReason,
  Origin,
} from "./finders/finder.js";
import type { Found } from "./finders/index.js";
import {
  numbered,
  routeName,
  routeSuggested,
  type Method,
  type Segment,
} from "./finders/names.js";
import type { Generated } from "./merge.js";
import { pointer, pointerOf } from "./pointer.js";
import type { PythonProject } from "./python-project.js";
import type { Gap } from "./schema.js";

/** Starts the line of the scanner's output that holds its document. */
export const SCAN_MARKER = "\u001ekoopla-scan ";

export type ScanFramework = "fastapi" | "flask";

/** An app object discovery found (scan.schema.json's found). */
export interface ScanFound {
  readonly target: string;
  readonly factory: boolean;
  readonly framework: ScanFramework;
  readonly file: string;
  readonly line: number;
}

export interface ScanCandidate {
  readonly finder: "sdk" | "fastapi-routes" | "flask-routes";
  readonly name?: string;
  readonly method?: Method;
  /** As the app writes it: {order_id} or <int:order_id>. */
  readonly path?: string;
  readonly file: string;
  readonly line: number;
  readonly description?: string;
  readonly idempotent?: true;
}

export interface ScanAction extends ScanCandidate {
  readonly input: JsonObject;
  readonly output: JsonObject;
}

export interface ScanEvent extends ScanCandidate {
  readonly name: string;
  readonly payload: JsonObject;
}

export interface ScanGap {
  readonly in:
    | {
        readonly kind: "action" | "event";
        readonly index: number;
        readonly place: "input" | "output" | "payload";
      }
    | { readonly kind: "schema"; readonly name: string };
  readonly at: string;
  readonly path: string;
  readonly reason: Extract<
    GapReason,
    "any" | "unsupported" | "missing" | "recursive"
  >;
  readonly type?: string;
  readonly body?: true;
  readonly file: string;
  readonly line: number;
}

export interface ScanException {
  readonly type: string;
  readonly message: string;
  readonly file: string | null;
  readonly line: number | null;
  readonly module?: string;
}

/** Why the scan stopped: E-PYTHON-ENV's reasons, then E-PYTHON-APP's. */
export interface ScanError {
  readonly reason:
    | "old_python"
    | "packages_missing"
    | "koopla_missing"
    | "not_found"
    | "ambiguous"
    | "import_failed"
    | "several_sdk_apps";
  readonly python?: string;
  readonly module?: string;
  readonly file?: string | null;
  readonly target?: string | null;
  readonly files?: number;
  readonly missing?: "module" | "attribute" | "type";
  readonly found?: string;
  readonly discovered?: string | null;
  readonly candidates?: readonly ScanFound[];
  readonly exception?: ScanException;
  readonly apps?: readonly { readonly file: string; readonly line: number }[];
}

interface Head {
  readonly koopla_scan: 1;
  /** The app's Python: "3.13.1". */
  readonly python: string;
}

export interface Scanned extends Head {
  readonly result: "scanned";
  /** module:attr, or module:factory() */
  readonly target: string;
  readonly framework: ScanFramework;
  readonly files: number;
  /** Whether koopla imports in the app's Python. */
  readonly koopla: boolean;
  readonly actions: readonly ScanAction[];
  readonly events: readonly ScanEvent[];
  readonly schemas: Readonly<Record<string, JsonObject>>;
  readonly gaps: readonly ScanGap[];
}

export type ScanDocument =
  | (Head & {
      readonly result: "discovered";
      readonly files: number;
      readonly target: ScanFound;
    })
  | Scanned
  | (Head & { readonly result: "error"; readonly error: ScanError });

/**
 * The document in a scanner's output, checked against the shape
 * scan.schema.json gives; undefined when there is none, as when the
 * interpreter can't start or the scanner itself crashed.
 */
export function scanDocumentOf(output: string): ScanDocument | undefined {
  const line = output
    .split("\n")
    .reverse()
    .find((l) => l.startsWith(SCAN_MARKER));
  if (line === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line.slice(SCAN_MARKER.length).trimEnd());
  } catch {
    return undefined;
  }
  return isScanDocument(value) ? value : undefined;
}

function isScanDocument(value: unknown): value is ScanDocument {
  if (!isObject(value) || value["koopla_scan"] !== 1) return false;
  if (typeof value["python"] !== "string") return false;
  switch (value["result"]) {
    case "discovered":
      return typeof value["files"] === "number" && isObject(value["target"]);
    case "error":
      return (
        isObject(value["error"]) && typeof value["error"]["reason"] === "string"
      );
    case "scanned":
      return (
        typeof value["target"] === "string" &&
        (value["framework"] === "fastapi" || value["framework"] === "flask") &&
        typeof value["files"] === "number" &&
        typeof value["koopla"] === "boolean" &&
        Array.isArray(value["actions"]) &&
        value["actions"].every(isCandidate) &&
        Array.isArray(value["events"]) &&
        value["events"].every(isCandidate) &&
        isObject(value["schemas"]) &&
        Array.isArray(value["gaps"])
      );
    default:
      return false;
  }
}

function isCandidate(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value["finder"] === "string" &&
    typeof value["file"] === "string" &&
    typeof value["line"] === "number"
  );
}

/** Where a Python candidate's types are: its index in the document. */
export interface ScanPlace {
  readonly kind: "action" | "event";
  readonly index: number;
}

/**
 * The scan's candidates, as ADR-0014's finders give them: routes named by
 * names.ts, a later route with a taken name numbered, and the SDK's
 * declarations first, so their names win (ADR-0014 §2).
 */
export function foundOf(scanned: Scanned): Found<ScanPlace> {
  const sdk: ActionCandidate<ScanPlace>[] = [];
  const routes: ActionCandidate<ScanPlace>[] = [];
  scanned.actions.forEach((action, index) => {
    const place = { kind: "action" as const, index };
    const common = {
      kind: "action" as const,
      input: place,
      output: place,
      ...(action.description === undefined
        ? {}
        : { description: action.description }),
      ...(action.idempotent === true ? { idempotent: true as const } : {}),
    };
    if (action.finder === "sdk" && action.name !== undefined) {
      sdk.push({
        ...common,
        name: action.name,
        origin: sdkOrigin("app.action", action),
        suggested: true,
      });
    } else if (action.method !== undefined && action.path !== undefined) {
      const segments = segmentsOf(action.path);
      routes.push({
        ...common,
        name: routeName(action.method, segments),
        origin: {
          kind: "route",
          label: `${action.method} ${action.path}`,
          file: action.file,
          line: action.line,
        },
        suggested: routeSuggested(action.method, segments),
      });
    }
  });
  const actions = new Map<string, ActionCandidate<ScanPlace>>();
  for (const candidate of [...sdk, ...numbered(routes)])
    if (!actions.has(candidate.name)) actions.set(candidate.name, candidate);
  const events: EventCandidate<ScanPlace>[] = scanned.events.map(
    (event, index) => ({
      kind: "event",
      name: event.name,
      origin: sdkOrigin("app.event", event),
      suggested: true,
      payload: { kind: "event", index },
    }),
  );
  return { actions: [...actions.values()], events, unread: [] };
}

function sdkOrigin(label: string, candidate: ScanCandidate): Origin {
  return { kind: "sdk", label, file: candidate.file, line: candidate.line };
}

/** "/orders/{order_id}" or "/orders/<int:order_id>" → names.ts's segments. */
export function segmentsOf(path: string): Segment[] {
  return path
    .split("/")
    .filter((part) => part !== "")
    .map((part): Segment => {
      const param =
        /^\{(\w+)(?::[^}]*)?\}$/u.exec(part)?.[1] ??
        /^<(?:\w+(?:\([^)]*\))?:)?(\w+)>$/u.exec(part)?.[1];
      return param === undefined
        ? { kind: "static", text: part }
        : { kind: "param", name: param, rest: false };
    });
}

/**
 * The entries the code describes for the chosen candidates: what merge
 * takes as "generated", with only the named schemas they use, and their
 * gaps as ADR-0014 §4's (ADR-0033 §12).
 */
export function generatePython(
  scanned: Scanned,
  actions: readonly ActionCandidate<ScanPlace>[],
  events: readonly EventCandidate<ScanPlace>[],
): { readonly generated: Generated; readonly gaps: readonly Gap[] } {
  const named = new Map<number, string>();
  const actionEntries: Record<string, JsonObject> = {};
  for (const candidate of actions) {
    const action = scanned.actions[candidate.input.index];
    if (action === undefined) continue;
    named.set(candidate.input.index, candidate.name);
    actionEntries[candidate.name] = {
      ...(action.description === undefined
        ? {}
        : { description: action.description }),
      input: action.input,
      output: action.output,
      ...(action.idempotent === true ? { idempotent: true } : {}),
    };
  }
  const eventEntries: Record<string, JsonObject> = {};
  const eventNames = new Map<number, string>();
  for (const candidate of events) {
    const event = scanned.events[candidate.payload.index];
    if (event === undefined) continue;
    eventNames.set(candidate.payload.index, candidate.name);
    eventEntries[candidate.name] = { payload: event.payload };
  }
  const schemas = reachable(scanned.schemas, [
    ...Object.values(actionEntries),
    ...Object.values(eventEntries),
  ]);
  const gaps: Gap[] = [];
  for (const gap of scanned.gaps) {
    const where = gapPlace(gap, named, eventNames, schemas);
    if (where === undefined) continue;
    gaps.push({
      at: `${where.at}${gap.at}`,
      path: `${where.path}${gap.path}`,
      reason: gap.reason,
      file: gap.file,
      line: gap.line,
      ...(gap.type === undefined ? {} : { type: gap.type }),
      ...(gap.body === true ? { body: true as const } : {}),
    });
  }
  return {
    generated: {
      actions: actionEntries,
      events: eventEntries,
      schemas,
      gaps: new Set(gaps.map((gap) => gap.at)),
    },
    gaps,
  };
}

function gapPlace(
  gap: ScanGap,
  actions: ReadonlyMap<number, string>,
  events: ReadonlyMap<number, string>,
  schemas: Readonly<Record<string, JsonObject>>,
): { readonly at: string; readonly path: string } | undefined {
  const where = gap.in;
  if (where.kind === "schema")
    return where.name in schemas
      ? { at: `/schemas/${pointerOf(where.name)}`, path: where.name }
      : undefined;
  const name = (where.kind === "action" ? actions : events).get(where.index);
  if (name === undefined) return undefined;
  return {
    at: pointer(
      where.kind === "action" ? "actions" : "events",
      name,
      where.place,
    ),
    path: `${name}.${where.place}`,
  };
}

/** The named schemas the entries use, directly or through each other. */
function reachable(
  schemas: Readonly<Record<string, JsonObject>>,
  roots: readonly JsonValue[],
): Record<string, JsonObject> {
  const kept = new Set<string>();
  const visit = (value: JsonValue | undefined): void => {
    if (Array.isArray(value)) {
      for (const item of value as readonly JsonValue[]) visit(item);
      return;
    }
    if (!isObject(value)) return;
    const ref = value["$ref"];
    if (typeof ref === "string" && ref.startsWith("#/schemas/")) {
      const name = ref.slice("#/schemas/".length);
      if (!kept.has(name) && name in schemas) {
        kept.add(name);
        visit(schemas[name]);
      }
    }
    for (const child of Object.values(value)) visit(child);
  };
  for (const root of roots) visit(root);
  return Object.fromEntries(
    Object.entries(schemas).filter(([name]) => kept.has(name)),
  );
}

/** Where the hub reaches the app in development (ADR-0033 §12). */
export function pythonTransportUrl(project: PythonProject): string {
  const flaskOnly =
    project.frameworks.some((f) => f.id === "flask") &&
    !project.frameworks.some((f) => f.id === "fastapi");
  return `http://localhost:${flaskOnly ? "5000" : "8000"}/koopla`;
}

/** The Python init runs the scan in, and how the user reaches it (spec §12.1, §12.4). */
export interface Interpreter {
  /** What to run: a virtual environment's python, or python3 on PATH. */
  readonly command: string;
  /**
   * Where it came from, as the Imported line shows it: ".venv",
   * "../../.venv", "~/envs/shop", or undefined for python3 on PATH.
   */
  readonly environment: string | undefined;
  /** pip in that Python: "pip", ".venv/bin/pip" or "python3 -m pip". */
  readonly pip: string;
}

/**
 * $VIRTUAL_ENV's Python, else a .venv/ or venv/ in the app root or a folder
 * above it up to the repository's top, else python3 on PATH (ADR-0033 §12).
 * Init never runs uv run or poetry run, which may install packages.
 */
export function interpreterOf(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Interpreter {
  const active = env["VIRTUAL_ENV"];
  if (active !== undefined && active !== "") {
    const dir = resolve(active);
    return {
      command: join(dir, "bin", "python"),
      environment: shownPath(root, dir, env["HOME"]),
      pip: "pip",
    };
  }
  for (let dir = root; ; dir = dirname(dir)) {
    for (const name of [".venv", "venv"]) {
      const venv = join(dir, name);
      if (existsSync(join(venv, "pyvenv.cfg"))) {
        const shown = slashes(relative(root, venv));
        return {
          command: join(venv, "bin", "python"),
          environment: shown,
          pip: `${shown}/bin/pip`,
        };
      }
    }
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) break;
  }
  return { command: "python3", environment: undefined, pip: "python3 -m pip" };
}

/** Relative inside the repository; outside it, with ~ for the home folder. */
function shownPath(
  root: string,
  dir: string,
  home: string | undefined,
): string {
  const top = repositoryTop(root);
  if (top !== undefined && (dir === top || dir.startsWith(top + sep)))
    return slashes(relative(root, dir));
  if (home !== undefined && home !== "" && dir.startsWith(home + sep))
    return `~/${slashes(dir.slice(home.length + 1))}`;
  return slashes(dir);
}

function repositoryTop(root: string): string | undefined {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

function slashes(path: string): string {
  return path.split(sep).join("/");
}

function isObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
