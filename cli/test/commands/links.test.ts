// koopla links code, list and revoke in every state of
// design/specs/cli-link.md §7 and §11, each in pretty, no-color and json
// (ADR-0035 §13). The team operator runs them against the team hub, as
// rules apply does; there is no artboard, so the Designer reviews the
// pretty snapshots against the spec's samples.
import type { Link } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { code } from "../../src/commands/links/code.js";
import { list } from "../../src/commands/links/list.js";
import { revoke } from "../../src/commands/links/revoke.js";
import { cleanApps } from "../support/apps.js";
import {
  problem,
  scriptedHub,
  type Request,
  type Route,
} from "../support/hub.js";
import {
  capture,
  snapshot,
  type Invocation,
  type ModeName,
} from "../support/modes.js";
import { OPERATOR_TOKEN } from "../support/rules-hub.js";
import {
  HOUR,
  NOW,
  TEAM,
  TEAM_NAME,
  at,
  linkCode,
  teamLink,
} from "../support/upstream.js";

const ENV = { KOOPLA_OPERATOR_TOKEN: OPERATOR_TOKEN };
const LOOPBACK = "http://localhost:7400";
const ALL: readonly ModeName[] = ["pretty", "no-color", "json"];

interface State {
  readonly hub?: string;
  readonly links?: readonly Link[] | Route;
  readonly code?: Route;
  readonly revoke?: Route;
  readonly answers?: readonly string[];
  readonly columns?: number;
}

function routes(s: State, sent: Request[] = []): Record<string, Route> {
  const hub = s.hub ?? TEAM;
  const links = s.links ?? [teamLink("ada"), teamLink("bo")];
  const logged =
    (route: Route): Route =>
    (request) => {
      sent.push(request);
      return typeof route === "function" ? route(request) : route;
    };
  return {
    [`${hub}/api/v1/hub`]: {
      status: 200,
      body: {
        name: hub === TEAM ? TEAM_NAME : "hub.local",
        version: "0.2.0",
        health: { status: "ok", checks: [] },
        you: { kind: "operator", role: "owner", member: null },
      },
    },
    [`${hub}/api/v1/links`]: logged(
      Array.isArray(links)
        ? { status: 200, body: { links } }
        : (links as Route),
    ),
    [`${hub}/api/v1/pairing-codes`]: logged(
      s.code ??
        ((request) => ({
          status: 201,
          body: linkCode((request.body as { link: string }).link),
        })),
    ),
    [`${hub}/api/v1/links/ada`]: logged(s.revoke ?? { status: 204 }),
    ...Object.fromEntries(
      ["adda", "carol", "cy"].map((name) => [
        `${hub}/api/v1/links/${name}`,
        logged(
          s.revoke ?? {
            status: 404,
            body: problem(404, "link_not_found", `No link is named ${name}.`),
          },
        ),
      ]),
    ),
  };
}

function invocation(s: State, sent?: Request[]): Invocation {
  return {
    commands: [code, list, revoke],
    env: ENV,
    now: () => NOW,
    fetch: () => scriptedHub(routes(s, sent)).fetch,
    ...(s.answers === undefined ? {} : { answers: s.answers }),
    ...(s.columns === undefined ? {} : { columns: s.columns }),
  };
}

async function state(
  name: string,
  argv: readonly string[],
  s: State = {},
  modes: readonly ModeName[] = ALL,
): Promise<void> {
  await snapshot(
    `commands/links-${name}`,
    ["links", ...argv, "--hub", s.hub ?? TEAM],
    invocation(s),
    modes,
  );
}

afterAll(cleanApps);

describe("koopla links code (§7.1)", () => {
  it("made", async () => {
    await state("code.made", ["code", "cy"]);
  });

  it("a loopback --hub: the URL is a placeholder", async () => {
    await state("code.loopback", ["code", "cy"], { hub: LOOPBACK });
  });

  it("a name already linked", async () => {
    await state("code.replaces", ["code", "ada"]);
  });

  it("E-BAD-ARGUMENT: a bad name, checked before anything is sent", async () => {
    const sent: Request[] = [];
    await state("code.bad-name", ["code", "ada-x"]);
    const { exit } = await capture(
      ["links", "code", "ada-x", "--hub", TEAM, "--json"],
      "json",
      invocation({}, sent),
    );
    expect(exit).toBe(2);
    expect(sent).toEqual([]);
  });

  it("the hub's link_name_invalid gets the same words", async () => {
    await state("code.hub-bad-name", ["code", "cy"], {
      code: {
        status: 422,
        body: problem(422, "link_name_invalid", "Not a link name."),
      },
    });
  });

  it("link_name_taken: E-HUB-ERROR with the hub's words", async () => {
    await state("code.name-taken", ["code", "cy"], {
      code: {
        status: 409,
        body: problem(
          409,
          "link_name_taken",
          "Apps named cy-… are already on this hub, and no link made them.",
        ),
      },
    });
  });

  it("asks for a link code with the name", async () => {
    const sent: Request[] = [];
    await capture(
      ["links", "code", "cy", "--hub", TEAM, "--json"],
      "json",
      invocation({}, sent),
    );
    expect(sent.at(-1)?.body).toEqual({ link: "cy" });
    expect(sent.at(-1)?.token).toBe(OPERATOR_TOKEN);
  });

  it("E-LINK-UNSUPPORTED: a team hub from before links", async () => {
    await state("code.unsupported", ["code", "cy"], {
      links: { status: 404, body: problem(404, "not_found", "No route.") },
    });
  });
});

describe("koopla links list (§7.2)", () => {
  it("two links, one with no apps", async () => {
    await state("list.two", ["list"], {
      links: [
        teamLink("ada"),
        teamLink("bo", {
          prefix: "kpl_hub_81c2",
          lastUsedAt: at(3 * HOUR),
          apps: [],
          connected: 0,
        }),
      ],
    });
  });

  it("never used", async () => {
    await state("list.never-used", ["list"], {
      links: [teamLink("ada", { lastUsedAt: null, connected: 0 })],
    });
  });

  it("none", async () => {
    await state("list.none", ["list"], { links: [] });
  });

  it("odd data: a 63-character name on the team hub, at width 60", async () => {
    const name = "abcdefghijklmnopqrst";
    await state(
      "list.odd-60",
      ["list"],
      {
        columns: 60,
        links: [
          teamLink(name, {
            apps: [`${name}-${"a".repeat(42)}`, `${name}-notes`],
          }),
        ],
      },
      ["pretty", "no-color"],
    );
  });

  it("odd data: width 200", async () => {
    await state("list.wide", ["list"], { columns: 200 }, ["pretty"]);
  });
});

describe("koopla links revoke (§7.3)", () => {
  it("revoked", async () => {
    await state("revoke.revoked", ["revoke", "ada", "--yes"]);
  });

  it("revoked, asked first", async () => {
    await state("revoke.asked", ["revoke", "ada"], { answers: ["y\r"] }, [
      "pretty",
      "no-color",
    ]);
  });

  it("declined: nothing is sent", async () => {
    const sent: Request[] = [];
    const { exit } = await capture(
      ["links", "revoke", "ada", "--hub", TEAM],
      "no-color",
      { ...invocation({ answers: ["\r"] }, sent) },
    );
    expect(exit).toBe(0);
    expect(sent.map((r) => r.method)).toEqual(["GET"]);
  });

  it("nothing to revoke: the name had a link", async () => {
    await state("revoke.nothing", ["revoke", "cy"], {
      revoke: { status: 204 },
    });
  });

  it("E-LINK-NOT-FOUND: no close name", async () => {
    await state("revoke.not-found", ["revoke", "carol"]);
  });

  it("E-LINK-NOT-FOUND: did you mean", async () => {
    await state("revoke.did-you-mean", ["revoke", "adda"]);
  });
});
