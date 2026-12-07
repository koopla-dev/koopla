// koopla replay's arguments and flags → ReplayRequest (spec cli-replay §2,
// §6), every flag and duration. Pure, so no hub and no Ui.
import { checkHubAPI } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import { ReplayArgumentError } from "../../src/commands/replay/errors.js";
import {
  commandArgs,
  selectionOf,
  timeOf,
  type ReplayInput,
} from "../../src/commands/replay/select.js";
import { plainText } from "../../src/kit/index.js";

const NOW = Date.parse("2026-12-07T11:00:00.000Z");
const EVT = "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S";
const EVT2 = "evt_01KC2D5A7B9C1D3E5F7G9H1J3K";
const CALL = "call_4f2a91c07d3e8b16";
const CALL_LONG = "call_4f2a91c07d3e8b164f2a91c07d3e8b16";

const input = (more: Partial<ReplayInput> = {}): ReplayInput => ({
  ids: [],
  all: false,
  ...more,
});

/** The error's headline and why, as a person reads them. */
function refusal(more: Partial<ReplayInput>, zone = "UTC"): string[] {
  try {
    selectionOf(input(more), NOW, zone);
  } catch (error) {
    if (!(error instanceof ReplayArgumentError)) throw error;
    expect(error.code).toBe("E-BAD-ARGUMENT");
    return [
      plainText(error.title),
      ...(error.why === undefined ? [] : [plainText(error.why)]),
    ];
  }
  throw new Error("expected a refusal");
}

describe("selectionOf: what each input selects (§2)", () => {
  it.each([
    ["an event id", { ids: [EVT] }, { ids: [EVT] }],
    ["call ids", { ids: [CALL, CALL_LONG] }, { ids: [CALL, CALL_LONG] }],
    ["repeated ids once", { ids: [EVT, EVT, EVT2] }, { ids: [EVT, EVT2] }],
    ["--app", { app: "budget" }, { app: "budget" }],
    ["--rule", { rule: "invoice-to-budget" }, { rule: "invoice-to-budget" }],
    ["--all", { all: true }, {}],
    [
      "ids and filters, with AND",
      { ids: [EVT], app: "budget", rule: "invoice-to-budget" },
      { ids: [EVT], app: "budget", rule: "invoice-to-budget" },
    ],
  ] as const)("%s", (_, more, select) => {
    const { request } = selectionOf(input(more), NOW, "UTC");
    expect(request).toEqual({ select, against: "original" });
    expect(checkHubAPI("ReplayRequest", request)).toEqual([]);
  });

  it.each([
    ["30m", "2026-12-07T10:30:00.000Z"],
    ["2h", "2026-12-07T09:00:00.000Z"],
    ["3d", "2026-12-04T11:00:00.000Z"],
    ["0m", "2026-12-07T11:00:00.000Z"],
    ["2026-12-07T10:00:00Z", "2026-12-07T10:00:00.000Z"],
    ["2026-12-07T10:00:00.250Z", "2026-12-07T10:00:00.250Z"],
    ["2026-12-07T12:00:00+02:00", "2026-12-07T10:00:00.000Z"],
    ["2026-12-07T10:00Z", "2026-12-07T10:00:00.000Z"],
  ])("--since %s is %s", (since, at) => {
    const { request } = selectionOf(input({ since }), NOW, "UTC");
    expect(request.select).toEqual({ since: at });
    expect(checkHubAPI("ReplayRequest", request)).toEqual([]);
  });

  it("--until, alone or with --since", () => {
    expect(
      selectionOf(input({ until: "30m" }), NOW, "UTC").request.select,
    ).toEqual({ until: "2026-12-07T10:30:00.000Z" });
    expect(
      selectionOf(input({ since: "3h", until: "2h" }), NOW, "UTC").request
        .select,
    ).toEqual({
      since: "2026-12-07T08:00:00.000Z",
      until: "2026-12-07T09:00:00.000Z",
    });
  });

  it.each([
    [undefined, "original"],
    ["original", "original"],
    ["current", "current"],
  ] as const)("--against %s sends %s", (against, sent) => {
    expect(
      selectionOf(input({ app: "budget", against }), NOW, "UTC").request
        .against,
    ).toBe(sent);
  });

  it.each(["1h30m", "2days", "2w", "-2h", "yesterday", "2026-12-07", "10:00"])(
    "%s isn't a time",
    (value) => {
      expect(() => timeOf("--since", value, NOW)).toThrow(ReplayArgumentError);
    },
  );
});

describe("selectionOf: E-BAD-ARGUMENT (§6)", () => {
  it("nothing named", () => {
    expect(refusal({})).toEqual([
      "Name the calls to replay",
      "koopla replay takes event or call ids, or a filter, so it never replays everything by accident.",
    ]);
  });

  it.each([
    { ids: [EVT] },
    { app: "budget" },
    { rule: "invoice-to-budget" },
    { since: "2h" },
    { until: "2h" },
  ])("--all with %j", (more) => {
    expect(refusal({ all: true, ...more })[0]).toBe(
      "--all can't be combined with ids or filters",
    );
  });

  it.each([
    "invoice-123",
    "evt_123",
    "call_XYZ",
    "EVT_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  ])("%s isn't an id", (id) => {
    expect(refusal({ ids: [id] })).toEqual([
      `${id} isn't an event or call id`,
      "Ids start with evt_ or call_. The Events page shows both.",
    ]);
  });

  it("too many ids", () => {
    const ids = Array.from(
      { length: 140 },
      (_, i) => `call_${i.toString(16).padStart(16, "0")}`,
    );
    expect(refusal({ ids })).toEqual([
      "Too many ids: 140",
      "koopla replay takes up to 100 at a time.",
    ]);
    expect(() =>
      selectionOf(input({ ids: ids.slice(0, 100) }), NOW, "UTC"),
    ).not.toThrow();
  });

  it("a bad time names its flag", () => {
    expect(refusal({ since: "2days" })).toEqual([
      "2days isn't a time",
      "--since takes a time like 2026-12-07T10:00:00Z, or a duration back from now: 30m, 2h or 3d.",
    ]);
    expect(refusal({ until: "soon" })[1]).toMatch(/^--until takes a time/u);
  });

  it("--since later than --until: local times, dates when the days differ", () => {
    expect(
      refusal({
        since: "2026-12-07T10:00:00Z",
        until: "2026-12-07T09:00:00Z",
      }),
    ).toEqual([
      "--since is later than --until",
      "Nothing can arrive after 10:00 and before 09:00.",
    ]);
    expect(
      refusal(
        { since: "2026-12-07T10:00:00Z", until: "2026-12-07T09:00:00Z" },
        "Europe/Amsterdam",
      )[1],
    ).toBe("Nothing can arrive after 11:00 and before 10:00.");
    expect(refusal({ since: "1h", until: "3d" })[1]).toBe(
      "Nothing can arrive after 2026-12-07 10:00 and before 2026-12-04 11:00.",
    );
  });

  it("--against takes original or current", () => {
    expect(refusal({ app: "budget", against: "latest" })).toEqual([
      "--against takes original or current, not latest",
      "original replays with the rules as they ran. current replays with the rules the hub runs now.",
    ]);
  });
});

describe("commandArgs: the command again, for tries and fixes (§3)", () => {
  it("in a fixed order, with --against current only when set", () => {
    expect(
      commandArgs(
        input({
          ids: [EVT],
          app: "budget",
          rule: "r",
          since: "2h",
          until: "1h",
          against: "current",
          hub: "https://hub.acme.internal",
        }),
      ),
    ).toEqual([
      "replay",
      EVT,
      "--app",
      "budget",
      "--rule",
      "r",
      "--since",
      "2h",
      "--until",
      "1h",
      "--against",
      "current",
      "--hub",
      "https://hub.acme.internal",
    ]);
    expect(commandArgs(input({ all: true, against: "original" }))).toEqual([
      "replay",
      "--all",
    ]);
  });

  it("flips --against", () => {
    expect(
      commandArgs(input({ app: "budget" }), { against: "current" }),
    ).toEqual(["replay", "--app", "budget", "--against", "current"]);
    expect(
      commandArgs(input({ app: "budget", against: "current" }), {
        against: undefined,
      }),
    ).toEqual(["replay", "--app", "budget"]);
  });

  it("keeps the first id and … over 3 ids when short", () => {
    const ids = [EVT, EVT2, CALL, CALL_LONG];
    expect(commandArgs(input({ ids }), { short: true })).toEqual([
      "replay",
      EVT,
      "…",
    ]);
    expect(
      commandArgs(input({ ids: ids.slice(0, 3) }), { short: true }),
    ).toEqual(["replay", EVT, EVT2, CALL]);
  });
});
