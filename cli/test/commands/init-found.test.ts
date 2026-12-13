// init's Found line, word by word (spec cli-init §1, BORG-506).
import { describe, expect, it } from "vitest";
import { foundText, JAVASCRIPT_COPY } from "../../src/commands/init/copy.js";
import { plainText, t } from "../../src/kit/index.js";
import type {
  ActionCandidate,
  EventCandidate,
  Origin,
} from "../../src/manifest/index.js";

const NONE = { kind: "object", properties: [] } as const;

function origin(kind: Origin["kind"]): Origin {
  return { kind, label: kind, file: "src/app.ts", line: 1 };
}

function actions(kind: Origin["kind"], n: number): ActionCandidate[] {
  return Array.from({ length: n }, (_, i) => ({
    kind: "action",
    name: `${kind}_${String(i)}`,
    origin: origin(kind),
    suggested: true,
    input: NONE,
    output: NONE,
  }));
}

function events(kind: Origin["kind"], n: number): EventCandidate[] {
  return Array.from({ length: n }, (_, i) => ({
    kind: "event",
    name: `${kind}.${String(i)}`,
    origin: origin(kind),
    suggested: true,
    payload: NONE,
  }));
}

interface Counts {
  readonly sdkActions?: number;
  readonly sdkEvents?: number;
  readonly routes?: number;
  readonly serverActions?: number;
  readonly suggestedEvents?: number;
  readonly onlyInFile?: number;
}

function found(counts: Counts): string {
  return plainText(
    foundText(
      {
        actions: [
          ...actions("sdk", counts.sdkActions ?? 0),
          ...actions("route", counts.routes ?? 0),
          ...actions("server-action", counts.serverActions ?? 0),
        ],
        events: [
          ...events("sdk", counts.sdkEvents ?? 0),
          ...events("route", counts.suggestedEvents ?? 0),
          ...events("db-write", counts.suggestedEvents ?? 0),
        ],
      },
      counts.onlyInFile ?? 0,
      JAVASCRIPT_COPY.nothingFound,
    ),
  );
}

describe("Found: the SDK part names its kinds", () => {
  it.each([
    [{ sdkActions: 1 }, "Found 1 action declared with the SDK"],
    [{ sdkActions: 2 }, "Found 2 actions declared with the SDK"],
    [{ sdkEvents: 1 }, "Found 1 event declared with the SDK"],
    [{ sdkEvents: 2 }, "Found 2 events declared with the SDK"],
    [
      { sdkActions: 1, sdkEvents: 2 },
      "Found 1 action and 2 events declared with the SDK",
    ],
  ])("%o: %s", (counts, line) => {
    expect(found(counts)).toBe(line);
  });

  it("bolds both counts", () => {
    expect(
      foundText(
        { actions: actions("sdk", 1), events: events("sdk", 2) },
        0,
        JAVASCRIPT_COPY.nothingFound,
      ),
    ).toEqual([
      "Found ",
      t.subject("1"),
      " action",
      " and ",
      t.subject("2"),
      " events",
      " declared with the SDK",
    ]);
  });
});

describe("Found: joining the parts", () => {
  it.each([
    [
      { sdkActions: 1, sdkEvents: 1, routes: 1 },
      "Found 1 action and 1 event declared with the SDK, and 1 route",
    ],
    [
      { sdkActions: 2, sdkEvents: 1, routes: 3, serverActions: 1 },
      "Found 2 actions and 1 event declared with the SDK, 3 routes, and 1 server action",
    ],
    [
      { sdkActions: 1, routes: 2, serverActions: 1 },
      "Found 1 action declared with the SDK, 2 routes and 1 server action",
    ],
    [
      { sdkEvents: 1, routes: 2 },
      "Found 1 event declared with the SDK and 2 routes",
    ],
    [{ routes: 3, serverActions: 1 }, "Found 3 routes and 1 server action"],
    [
      { routes: 2, serverActions: 1, onlyInFile: 1 },
      "Found 2 routes, 1 server action and 1 only in koopla.json",
    ],
  ])("%o: %s", (counts, line) => {
    expect(found(counts)).toBe(line);
  });
});

describe("Found: what it leaves out", () => {
  it("doesn't count events from webhook handlers or database writes", () => {
    expect(found({ routes: 1, suggestedEvents: 2 })).toBe("Found 1 route");
  });

  it("says nothing was found when the SDK declares nothing", () => {
    expect(found({ suggestedEvents: 1 })).toBe(
      "Found no routes or server actions",
    );
    expect(found({ onlyInFile: 3 })).toBe(
      "Found no routes or server actions, and 3 only in koopla.json",
    );
  });
});
