// koopla.json × the code → Drift: what `koopla init --yes` would change in
// koopla.json now (ADR-0021 §11). It runs init's own scan, choices and merge,
// asks nothing and writes nothing, so re-running init always clears it.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { JsonObject } from "../kit/index.js";
import { findCandidates } from "./finders/index.js";
import type { Origin } from "./finders/finder.js";
import { merge, type Change } from "./merge.js";
import { chosenOf, offersOf } from "./offers.js";
import { createScan, loadTypeScript } from "./program.js";
import { readProject } from "./project.js";
import { generateEntries } from "./schema.js";

/** A change init would make, with where the code declares it when found. */
export interface Drifted extends Change {
  /** For an action or event a finder traced: where it is in the code. */
  readonly origin?: Origin;
}

export type Drift =
  | { readonly status: "current" }
  | { readonly status: "behind"; readonly changes: readonly Drifted[] }
  | {
      readonly status: "skipped";
      readonly reason: DriftSkipped;
      /** The error's message, for scan_failed only. */
      readonly message?: string;
    };

/** Why drift wasn't checked (ADR-0021 §11.2). */
export type DriftSkipped =
  "no_project" | "python" | "not_installed" | "nothing_found" | "scan_failed";

/** The members of koopla.json that later runs keep (ADR-0014 §5). */
const HEAD = ["koopla", "app", "version", "transport"] as const;

/**
 * What `koopla init --yes` would change in file, the checked koopla.json in
 * root, from the code there now. It loads the compiler through program.ts,
 * asks nothing and writes nothing. It never throws: a scan that fails is
 * skipped with its message, since a warning's bug mustn't fail a run.
 */
export async function driftOf(root: string, file: JsonObject): Promise<Drift> {
  try {
    const read = await readProject(root);
    if (read.kind === "no-package-json")
      return { status: "skipped", reason: "no_project" };
    // Reading a Python app's code runs it in its own Python, which koopla
    // test doesn't do yet: init --dry-run compares it (ADR-0033 §12).
    if (read.kind === "python") return { status: "skipped", reason: "python" };
    const { project } = read;
    // Without the app's dependencies, an interface that extends a library
    // type loses members without a gap: drift that isn't there (§11.2).
    if (project.dependencies.size > 0 && !hasNodeModules(root))
      return { status: "skipped", reason: "not_installed" };
    const scan = createScan(await loadTypeScript(), project);
    const found = await findCandidates(scan);
    if (found.actions.length + found.events.length === 0)
      return { status: "skipped", reason: "nothing_found" };
    const offered = offersOf(found, file, { yes: true });
    const actions = chosenOf(offered.actions);
    const events = chosenOf(offered.events);
    const built = generateEntries(
      scan,
      found.actions.filter((a) => actions.has(a.name)),
      found.events.filter((e) => events.has(e.name)),
    );
    const merged = merge({
      head: Object.fromEntries(
        HEAD.filter((key) => key in file).map((key) => [
          key,
          file[key] ?? null,
        ]),
      ),
      generated: built.generated,
      chosen: { actions, events },
      file,
    });
    if (merged.changes.length === 0) return { status: "current" };
    const origins = new Map<string, Origin>([
      ...found.actions.map((a) => [`action:${a.name}`, a.origin] as const),
      ...found.events.map((e) => [`event:${e.name}`, e.origin] as const),
    ]);
    return {
      status: "behind",
      changes: merged.changes.map((change) => {
        const origin = origins.get(`${change.kind}:${change.name}`);
        return origin === undefined ? change : { ...change, origin };
      }),
    };
  } catch (error) {
    return {
      status: "skipped",
      reason: "scan_failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * A node_modules folder in root or any folder above it, where Node looks.
 * Yarn's Plug'n'Play has none, and the pinned compiler can't resolve
 * through it either, so it counts as not installed.
 */
function hasNodeModules(root: string): boolean {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules"))) return true;
    if (dirname(dir) === dir) return false;
  }
}
