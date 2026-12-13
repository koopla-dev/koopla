// The registry: every finder, in precedence order (ADR-0014 §2). When two
// candidates of the same kind share a name, the earlier finder's wins.
// Adding a framework is one finder file, an entry here, a fixture app and
// its snapshots.
import type { Scan } from "../program.js";
import { resolves, type Project } from "../project.js";
import { drizzle } from "./drizzle.js";
import { express } from "./express.js";
import type {
  ActionCandidate,
  Candidate,
  EventCandidate,
  Finder,
  TypeSource,
} from "./finder.js";
import { nextRoutes } from "./next-routes.js";
import { nextServerActions } from "./next-server-actions.js";
import { sdk } from "./sdk.js";
import { SDK_PACKAGE, unreadSdkCalls, type Unread } from "./sdk-unread.js";

export const finders: readonly Finder[] = [
  sdk,
  nextRoutes,
  nextServerActions,
  express,
  drizzle,
];

/** The finders that find routes: init needs one of them on a first run. */
export const ROUTE_FINDERS: readonly string[] = [nextRoutes.id, express.id];

export function appliesTo(project: Project): Finder[] {
  return finders.filter((finder) => finder.applies(project));
}

export interface Found<S = TypeSource> {
  readonly actions: readonly ActionCandidate<S>[];
  readonly events: readonly EventCandidate<S>[];
  /**
   * The SDK calls the SDK finder can't read, because @koopla/sdk isn't a
   * dependency or isn't installed (spec cli-init §1.1). Never offered.
   */
  readonly unread: readonly Unread[];
}

/** Runs every finder that applies, in order; the first of a name wins. */
export async function findCandidates(scan: Scan): Promise<Found> {
  const actions = new Map<string, ActionCandidate>();
  const events = new Map<string, EventCandidate>();
  for (const finder of appliesTo(scan.project)) {
    for (const candidate of await finder.find(scan)) {
      add(candidate, actions, events);
    }
  }
  return {
    actions: [...actions.values()],
    events: [...events.values()],
    unread: sdkReadable(scan.project) ? [] : await unreadSdkCalls(scan),
  };
}

/** Whether the SDK finder can read the app: the SDK is a dependency, installed. */
export function sdkReadable(project: Project): boolean {
  return (
    project.dependencies.has(SDK_PACKAGE) && resolves(project.root, SDK_PACKAGE)
  );
}

function add(
  candidate: Candidate,
  actions: Map<string, ActionCandidate>,
  events: Map<string, EventCandidate>,
): void {
  if (candidate.kind === "action") {
    if (!actions.has(candidate.name)) actions.set(candidate.name, candidate);
  } else if (!events.has(candidate.name)) {
    events.set(candidate.name, candidate);
  }
}
