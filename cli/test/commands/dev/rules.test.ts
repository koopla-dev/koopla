// koopla dev's rules (ADR-0036 §7): the folder merged into the dev hub's
// set by source, both conflicts, two folders sharing a hub, leaving, a file
// that keeps the previous set, no change applying nothing, and the request
// t sends. The hub is the rules commands' scripted one, which plans from
// the documents sent; events and previews are answered here.
import { join } from "node:path";
import type { RuleSet } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import {
  applyFolder,
  changesOf,
  leaveFolder,
  mergeRules,
  owns,
  readFolder,
  rulesFolder,
  savedFiles,
  shownPath,
  testRequest,
  testRule,
  RuleUnavailableError,
  type RulesFolder,
} from "../../../src/commands/dev/rules.js";
import { HubClient, RulesConflictError } from "../../../src/hub/index.js";
import type { Fetch } from "../../../src/router/index.js";
import { cleanApps, remove, tempDir, write } from "../../support/apps.js";
import { scriptedHub, type Request } from "../../support/hub.js";
import {
  LOCAL,
  OPERATOR_TOKEN,
  rulesHub,
  type RulesHubOptions,
} from "../../support/rules-hub.js";
import { FAILING_PREVIEW } from "./board.js";
import { event, evt } from "./fixtures.js";

afterAll(cleanApps);

const rule = (id: string, on = "shop.order.paid", more = ""): string =>
  `rule: ${id}\non: ${on}\ncall: invoicer.create_invoice\nmap:\n  billTo: $.customer.email\n${more}`;

/**
 * A hub, its requests, and a client to it as koopla dev's operator. events
 * answers GET /api/v1/events and POST /api/v1/rules/preview.
 */
function hub(options: RulesHubOptions = {}, events?: Fetch) {
  const scripted = scriptedHub(rulesHub(options).routes);
  const requests: Request[] = scripted.requests;
  let before: (() => Promise<void>) | undefined;
  const fetch: Fetch = async (url, init) => {
    const path = url.slice(LOCAL.length);
    if (
      events !== undefined &&
      (path.startsWith("/api/v1/events") || path === "/api/v1/rules/preview")
    )
      return events(url, init);
    if (init.method === "PUT" && before !== undefined) {
      const run = before;
      before = undefined;
      await run();
    }
    return scripted.fetch(url, init);
  };
  const client = new HubClient(LOCAL, {
    fetch,
    signal: new AbortController().signal,
    command: "dev",
    token: OPERATOR_TOKEN,
  });
  return {
    client,
    requests,
    puts: () => requests.filter((r) => r.method === "PUT").length,
    /** Runs work just before the next PUT reaches the hub. */
    beforePut: (work: () => Promise<void>) => {
      before = work;
    },
    active: async (): Promise<RuleSet> => client.activeRules({ timeout: 1000 }),
  };
}

/** Two app folders side by side in one home: shop and invoicer. */
function workspace(): {
  readonly home: string;
  readonly shop: RulesFolder;
  readonly invoicer: RulesFolder;
} {
  const home = tempDir();
  return {
    home,
    shop: rulesFolder(join(home, "shop"), home),
    invoicer: rulesFolder(join(home, "invoicer"), home),
  };
}

const sources = (set: RuleSet) =>
  set.rules.map((r) => [r.rule, r.source] as const);

describe("the merge", () => {
  const active: RuleSet = {
    revision: 4,
    appliedAt: "2026-12-12T14:00:00.000Z",
    commit: "",
    rules: [
      {
        rule: "budget-sync",
        on: "invoicer.invoice.created",
        call: "budget.add_row",
        source: "/work/invoicer/rules/budget.yaml",
        digest: `sha256:${"1".repeat(64)}`,
        definition: { rule: "budget-sync", on: "x.y", call: "budget.add_row" },
      },
      {
        rule: "old-one",
        on: "shop.order.paid",
        call: "invoicer.create_invoice",
        source: "/work/shop/rules/old.yaml",
        digest: `sha256:${"2".repeat(64)}`,
        definition: { rule: "old-one" },
      },
      {
        rule: "from-git",
        on: "shop.order.paid",
        call: "mailer.send",
        source: "rules/from-git.yaml",
        digest: `sha256:${"3".repeat(64)}`,
        definition: { rule: "from-git" },
      },
    ],
  };

  it("keeps every other folder's rule as the hub returned it, replaces this folder's, and sends ours last", () => {
    expect(
      mergeRules(active, "/work/shop/rules", [
        { source: "/work/shop/rules/new.yaml", rule: { rule: "new-one" } },
      ]),
    ).toEqual({
      basedOn: 4,
      rules: [
        {
          source: "/work/invoicer/rules/budget.yaml",
          rule: { rule: "budget-sync", on: "x.y", call: "budget.add_row" },
        },
        { source: "rules/from-git.yaml", rule: { rule: "from-git" } },
        { source: "/work/shop/rules/new.yaml", rule: { rule: "new-one" } },
      ],
    });
  });

  it("owns a source by its folder, not by a name that starts the same", () => {
    expect(owns("/work/shop/rules", "/work/shop/rules/a.yaml")).toBe(true);
    expect(owns("/work/shop/rules", "/work/shop/rules/deep/a.yaml")).toBe(true);
    expect(owns("/work/shop/rules", "/work/shop/rules-old/a.yaml")).toBe(false);
    expect(owns("/work/shop/rules", "rules/a.yaml")).toBe(false);
  });

  it("prints a path relative to the session's folder, else with ~", () => {
    const folder = rulesFolder("/home/ada/shop", "/home/ada");
    expect(shownPath(folder, "/home/ada/shop/rules/a.yaml")).toBe(
      "rules/a.yaml",
    );
    expect(shownPath(folder, "/home/ada/invoicer/rules/b.yaml")).toBe(
      "~/invoicer/rules/b.yaml",
    );
    expect(shownPath(folder, "/srv/rules/c.yaml")).toBe("/srv/rules/c.yaml");
    expect(shownPath(folder, "rules/from-git.yaml")).toBe(
      "rules/from-git.yaml",
    );
  });

  it("counts a plan's changes, and names the files they came from", () => {
    const changes = changesOf({
      basedOn: 4,
      rules: [
        { rule: "a", change: "added" },
        { rule: "b", change: "changed" },
        { rule: "c", change: "unchanged" },
        { rule: "old-one", change: "removed" },
      ],
    });
    expect(changes).toEqual({
      changed: ["b"],
      added: ["a"],
      removed: ["old-one"],
    });
    const folder = rulesFolder("/work/shop", "/home/ada");
    const file = (id: string) => ({
      file: `rules/${id}.yaml`,
      source: `/work/shop/rules/${id}.yaml`,
      document: { rule: id },
      id,
      locate: () => ({ line: 1, column: 1 }),
    });
    expect(
      savedFiles(folder, changes, [file("b"), file("a"), file("c")], active),
    ).toEqual(["rules/a.yaml", "rules/b.yaml", "rules/old.yaml"]);
  });
});

describe("applying a folder", () => {
  it("applies its files with absolute sources, and says what it did", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/invoice.yaml", rule("invoice-on-order"));
    const h = hub();
    const outcome = await applyFolder(h.client, shop);
    const file = join(shop.path, "invoice.yaml");
    expect(outcome).toEqual({
      kind: "applied",
      files: [
        {
          path: "rules/invoice.yaml",
          file,
          rules: [{ id: "invoice-on-order", line: 1 }],
          problems: [],
        },
      ],
      saved: ["rules/invoice.yaml"],
      changed: [],
      added: ["invoice-on-order"],
      removed: [],
    });
    expect(sources(await h.active())).toEqual([["invoice-on-order", file]]);
    const put = h.requests.find((r) => r.method === "PUT");
    expect(put?.body).toEqual({
      basedOn: 0,
      rules: [
        {
          source: file,
          rule: {
            rule: "invoice-on-order",
            on: "shop.order.paid",
            call: "invoicer.create_invoice",
            map: { billTo: "$.customer.email" },
          },
        },
      ],
    });
  });

  it("applies nothing when a save changes nothing: no PUT, and no toast", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/invoice.yaml", rule("invoice-on-order"));
    const h = hub();
    await applyFolder(h.client, shop);
    const outcome = await applyFolder(h.client, shop);
    expect(outcome.kind).toBe("unchanged");
    expect(h.puts()).toBe(1);
  });

  it("keeps the hub's previous set when a file has a problem, sending nothing", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub();
    await applyFolder(h.client, shop);
    const sent = h.requests.length;
    write(shop.cwd, "rules/a.yaml", rule("a", "shop.order.paid", "retry: 3\n"));
    write(shop.cwd, "rules/b.yaml", "rule: b\non: x: y\n");
    const outcome = await applyFolder(h.client, shop);
    expect(h.requests.length).toBe(sent);
    expect(outcome).toMatchObject({
      kind: "refused",
      byHub: false,
      files: [
        {
          path: "rules/a.yaml",
          file: join(shop.path, "a.yaml"),
          problems: [{ line: 6, at: "/retry" }],
        },
        {
          path: "rules/b.yaml",
          file: join(shop.path, "b.yaml"),
          rules: [],
          problems: [{ line: 2, code: "E-RULE-SYNTAX", at: "" }],
        },
      ],
    });
    expect(sources(await h.active())).toEqual([
      ["a", join(shop.path, "a.yaml")],
    ]);
  });

  it("puts the hub's problems on this folder's file at their line, naming the rule", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({
      refuse: {
        problems: [
          {
            code: "rule_incompatible",
            at: "/rules/0/rule/map/billTo",
            message: "$.customer.email isn't in shop.order.paid",
          },
        ],
      },
    });
    const outcome = await applyFolder(h.client, shop);
    expect(outcome).toEqual({
      kind: "refused",
      byHub: true,
      files: [
        {
          path: "rules/a.yaml",
          file: join(shop.path, "a.yaml"),
          rules: [{ id: "a", line: 1 }],
          problems: [
            {
              line: 5,
              column: 11,
              code: "rule_incompatible",
              at: "/map/billTo",
              message: "$.customer.email isn't in shop.order.paid",
              rule: "a",
            },
          ],
        },
      ],
    });
    expect(h.puts()).toBe(0);
  });

  it("reads a missing rules folder as no rules", async () => {
    const { shop } = workspace();
    expect(await readFolder(shop)).toEqual({
      infos: [],
      files: [],
      refused: false,
    });
    expect(await applyFolder(hub().client, shop)).toEqual({
      kind: "unchanged",
      files: [],
    });
  });
});

describe("conflicts", () => {
  it("merges again after 409 rules_changed", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({ puts: ["rules_changed"] });
    const outcome = await applyFolder(h.client, shop);
    expect(outcome.kind).toBe("applied");
    expect(h.puts()).toBe(2);
    expect(
      h.requests.filter((r) => r.method === "GET" && r.url.endsWith("/rules")),
    ).toHaveLength(2);
  });

  it("gives up after 3 merges, with the hub's conflict", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({
      puts: ["rules_changed", "rules_changed", "rules_changed", "apply"],
    });
    const error = await applyFolder(h.client, shop).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RulesConflictError);
    expect((error as RulesConflictError).conflict).toBe("rules_changed");
    expect(h.puts()).toBe(3);
    expect((await h.active()).rules).toEqual([]);
  });

  it("doesn't undo another session's apply that landed first", async () => {
    const { shop, invoicer } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    write(invoicer.cwd, "rules/b.yaml", rule("b", "invoicer.invoice.created"));
    const h = hub();
    h.beforePut(async () => {
      await applyFolder(h.client, invoicer);
    });
    expect((await applyFolder(h.client, shop)).kind).toBe("applied");
    expect(sources(await h.active())).toEqual([
      ["a", join(shop.path, "a.yaml")],
      ["b", join(invoicer.path, "b.yaml")],
    ]);
  });

  it("checks again after 409 contracts_changed, and puts the same set", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({ puts: ["contracts_changed"] });
    expect((await applyFolder(h.client, shop)).kind).toBe("applied");
    expect(
      h.requests.map((r) => `${r.method} ${r.url.slice(LOCAL.length)}`),
    ).toEqual([
      "GET /api/v1/rules",
      "POST /api/v1/rules/plan",
      "PUT /api/v1/rules",
      "POST /api/v1/rules/plan",
      "PUT /api/v1/rules",
    ]);
  });

  it("gives up after 3 puts that meet contracts_changed", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({
      puts: ["contracts_changed", "contracts_changed", "contracts_changed"],
    });
    const error = await applyFolder(h.client, shop).catch((e: unknown) => e);
    expect((error as RulesConflictError).conflict).toBe("contracts_changed");
    expect(h.puts()).toBe(3);
  });

  it("is refused by the hub when a contract published during the check breaks a rule", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({
      puts: ["contracts_changed"],
      refuse: {
        from: 2,
        problems: [
          {
            code: "rule_incompatible",
            at: "/rules/0/rule/call",
            message: "gone",
          },
        ],
      },
    });
    const outcome = await applyFolder(h.client, shop);
    expect(outcome).toMatchObject({ kind: "refused", byHub: true });
    expect(h.puts()).toBe(1);
  });
});

describe("two folders on one dev hub", () => {
  it("each replaces only its own rules", async () => {
    const { shop, invoicer } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    write(invoicer.cwd, "rules/b.yaml", rule("b", "invoicer.invoice.created"));
    const h = hub();
    await applyFolder(h.client, shop);
    await applyFolder(h.client, invoicer);
    remove(shop.cwd, "rules/a.yaml");
    write(shop.cwd, "rules/c.yaml", rule("c"));
    const outcome = await applyFolder(h.client, shop);
    expect(outcome).toMatchObject({
      kind: "applied",
      saved: ["rules/a.yaml", "rules/c.yaml"],
      added: ["c"],
      removed: ["a"],
      changed: [],
    });
    expect(sources(await h.active())).toEqual([
      ["b", join(invoicer.path, "b.yaml")],
      ["c", join(shop.path, "c.yaml")],
    ]);
  });

  it("refuses a duplicate id across folders, on the file that brought it", async () => {
    const { shop, invoicer } = workspace();
    write(
      invoicer.cwd,
      "rules/b.yaml",
      rule("same", "invoicer.invoice.created"),
    );
    write(shop.cwd, "rules/a.yaml", rule("same"));
    const h = hub();
    await applyFolder(h.client, invoicer);
    const outcome = await applyFolder(h.client, shop);
    expect(outcome).toMatchObject({
      kind: "refused",
      byHub: true,
      files: [
        {
          path: "rules/a.yaml",
          problems: [{ code: "rule_duplicate", at: "/rule", line: 1 }],
        },
      ],
    });
    expect(outcome.files).toHaveLength(1);
  });

  it("leaving removes only the leaving folder's rules", async () => {
    const { shop, invoicer } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    write(invoicer.cwd, "rules/b.yaml", rule("b", "invoicer.invoice.created"));
    const h = hub();
    await applyFolder(h.client, shop);
    await applyFolder(h.client, invoicer);
    expect(await leaveFolder(h.client, invoicer)).toEqual({
      kind: "applied",
      files: [],
      saved: ["rules/b.yaml"],
      changed: [],
      added: [],
      removed: ["b"],
    });
    expect(sources(await h.active())).toEqual([
      ["a", join(shop.path, "a.yaml")],
    ]);
    expect((await leaveFolder(h.client, invoicer)).kind).toBe("unchanged");
  });
});

describe("t's request", () => {
  /** Events newest first for on=shop.order.paid; previews answered. */
  function eventsHub(newest: string | undefined) {
    const seen: string[] = [];
    const fetch: Fetch = (url, init) => {
      seen.push(`${init.method ?? "GET"} ${url.slice(LOCAL.length)}`);
      const body = url.startsWith(`${LOCAL}/api/v1/events`)
        ? {
            events: newest === undefined ? [] : [event({ id: newest })],
            next: null,
          }
        : FAILING_PREVIEW;
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    return { fetch, seen };
  }

  it("sends the rule as its file reads now, on the newest event it listens for", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const events = eventsHub(evt(7));
    const h = hub({}, events.fetch);
    await applyFolder(h.client, shop);
    write(
      shop.cwd,
      "rules/a.yaml",
      rule("a", "shop.order.paid", "retry:\n  attempts: 2\n"),
    );
    const file = join(shop.path, "a.yaml");
    expect(await testRequest(h.client, shop, "a", file)).toEqual({
      rule: {
        rule: "a",
        on: "shop.order.paid",
        call: "invoicer.create_invoice",
        map: { billTo: "$.customer.email" },
        retry: { attempts: 2 },
      },
      event: evt(7),
    });
    expect(events.seen).toEqual([
      "GET /api/v1/events?on=shop.order.paid&limit=1",
    ]);
  });

  it("asks for a sample when no event has come yet", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({}, eventsHub(undefined).fetch);
    expect(
      await testRequest(h.client, shop, "a", join(shop.path, "a.yaml")),
    ).toMatchObject({ sample: "one" });
  });

  it("uses the hub's rule when the file is gone or isn't known", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const h = hub({}, eventsHub(undefined).fetch);
    await applyFolder(h.client, shop);
    remove(shop.cwd, "rules/a.yaml");
    const request = await testRequest(
      h.client,
      shop,
      "a",
      join(shop.path, "a.yaml"),
    );
    expect(request.rule).toMatchObject({ rule: "a", on: "shop.order.paid" });
    expect(await testRequest(h.client, shop, "a", null)).toEqual(request);
    await expect(testRequest(h.client, shop, "nope", null)).rejects.toThrow(
      RuleUnavailableError,
    );
  });

  it("can't test a file that doesn't read, and says where", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", "rule: a\non: x: y\n");
    const h = hub({}, eventsHub(undefined).fetch);
    const error = await testRequest(
      h.client,
      shop,
      "a",
      join(shop.path, "a.yaml"),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RuleUnavailableError);
    expect((error as Error).message).toMatch(/^rules\/a\.yaml:2 /u);
  });

  it("runs the preview with that request", async () => {
    const { shop } = workspace();
    write(shop.cwd, "rules/a.yaml", rule("a"));
    const events = eventsHub(evt(3));
    const h = hub({}, events.fetch);
    expect(
      await testRule(h.client, shop, "a", join(shop.path, "a.yaml")),
    ).toEqual(FAILING_PREVIEW);
    expect(events.seen.at(-1)).toBe("POST /api/v1/rules/preview");
  });
});
