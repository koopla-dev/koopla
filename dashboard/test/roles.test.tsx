// Role-aware controls on the pages that change things (design/specs/
// dashboard-settings.md §6, ADR-0038 §4): what a viewer, an editor, an owner
// and the operator see on Overview, Apps, Rules, Events, Contracts, Audit and
// Settings › Pairing and tokens; the viewer's note; a 403 on one change per
// page; a role that drops mid-visit; and axe for a viewer's pages.
import type { ManifestDetail } from "@koopla/spec/types";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entry, ruleApplied } from "./audit-data.js";
import {
  budgetComparison,
  budgetManifest,
  pausedAt,
} from "./contracts-data.js";
import { anApp, aRule, iso, MIN, NOW, ruleSetOf } from "./data.js";
import {
  detailOf,
  event,
  eventId,
  schemaMismatch,
  stats,
} from "./events-data.js";
import {
  FakeAuditApi,
  FakeContractsApi,
  FakeEventsApi,
  FakeHubApi,
  token,
} from "./hub-api.js";
import { withViewport } from "./layout.js";
import { app, asRole, hub, renderDashboard } from "./render.js";
import {
  aDraft,
  aPreview,
  aState,
  FakeRulesApi,
  pausedState,
} from "./rules-api.js";
import { activeRule, ruleSet } from "./replay-data.js";

Element.prototype.scrollIntoView = vi.fn();
withViewport();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Who = "viewer" | "editor" | "owner" | "the operator";

/** Every kind of person, with whether they may change things as an editor. */
const WHO: readonly [Who, boolean][] = [
  ["viewer", false],
  ["editor", true],
  ["owner", true],
  ["the operator", true],
];

/** The connection's status for each: the operator has no member. */
const as = (who: Who) => (who === "the operator" ? asRole() : asRole(who));

const NOTE =
  "You're a viewer: you can see everything but not change it. An owner can change your role.";
const note = () => screen.queryByText(NOTE);

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

/** What the live regions say now. */
const said = () =>
  screen
    .queryAllByRole("status")
    .map((s) => s.textContent)
    .join(" | ");

/** A 403 as the hub says it, naming the role the change needs. */
const forbidden = (role: "editor" | "owner") =>
  new Response(
    JSON.stringify({
      type: "https://koopla.dev/docs/errors/forbidden",
      title: "Forbidden",
      status: 403,
      code: "forbidden",
      role,
    }),
    { status: 403, headers: { "Content-Type": "application/problem+json" } },
  );

type Api = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * An api whose change is refused with a 403, and whose GET /api/v1/hub says
 * the person has since become `now`: what the hub does after a demotion.
 */
function refusing(
  inner: Api,
  refused: (method: string, path: string) => boolean,
  needs: "editor" | "owner",
  now: "viewer" | "editor",
): Api {
  return (url, init) => {
    const method = init?.method ?? "GET";
    const path = new URL(url, "http://hub").pathname;
    if (path === "/api/v1/hub")
      return Promise.resolve(
        Response.json({ ...hub, you: asRole(now).hub?.you }),
      );
    if (refused(method, path)) return Promise.resolve(forbidden(needs));
    return inner(url, init);
  };
}

const EDITOR_FORBIDDEN =
  "Only editors and owners can do this. Your role is now viewer.";

/** The Overview's eight apps. */
const eight = [
  "shop",
  "invoicer",
  "notes",
  "crm",
  "mailer",
  "budget",
  "stock",
  "cal",
].map((id) => anApp(id));

/** An event whose call to budget.add_row failed, and one that was delivered. */
function failedBoard(api: FakeEventsApi) {
  const rows = [
    event(1),
    event(2, {
      app: "invoicer",
      event: "invoice.created",
      status: "failed",
      deliveries: [schemaMismatch({ call: "call_01" })],
    }),
  ];
  api.events = rows;
  for (const r of rows) api.details.set(r.id, detailOf(r));
  api.stats = stats();
  api.rules = ruleSet(4, [activeRule("invoice-to-budget")]);
  api.revisions.set(3, ruleSet(3, [activeRule("invoice-to-budget")]));
}

describe("Overview", () => {
  const stream = () => screen.getByRole("region", { name: "Event stream" });
  const NAME = "Replay invoicer.invoice.created to budget.add_row";

  describe.each(WHO)("as %s", (who, mayEdit) => {
    it(`${mayEdit ? "offers" : "doesn't offer"} Replay on the failed line, and keeps the line`, async () => {
      const api = new FakeEventsApi();
      failedBoard(api);
      await renderDashboard({
        apps: eight,
        tokens: [],
        api: api.handle,
        status: as(who),
      });
      const failed = await within(stream()).findByRole("link", {
        name: /invoicer\.invoice\.created/,
      });
      expect(failed.getAttribute("href")).toBe(`/events?event=${eventId(2)}`);
      if (mayEdit)
        expect(await within(stream()).findByRole("button", { name: NAME }));
      else
        expect(
          within(stream()).queryByRole("button", { name: /^Replay/ }),
        ).toBeNull();
      expect(note() !== null).toBe(!mayEdit);
    });
  });

  it("says who can pair on an empty hub, with no pairing card, to a viewer", async () => {
    await renderDashboard({ apps: [], tokens: [], status: asRole("viewer") });
    expect(
      await screen.findByRole("heading", { name: "No apps yet" }),
    ).toBeTruthy();
    expect(
      screen.getByText("An editor or owner can pair one in Settings."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create pairing code" }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Pair a new app" }),
    ).toBeNull();
  });

  it("keeps Replay for an editor on an empty hub's card", async () => {
    await renderDashboard({ apps: [], tokens: [], status: asRole("editor") });
    expect(
      await screen.findByRole("button", { name: "Create pairing code" }),
    ).toBeTruthy();
    expect(note()).toBeNull();
  });

  it("says why a Replay was refused, in the live region", async () => {
    const api = new FakeEventsApi();
    failedBoard(api);
    const user = userEvent.setup();
    await renderDashboard({
      apps: eight,
      tokens: [],
      api: refusing(
        api.handle,
        (m, p) => m === "POST" && p === "/api/v1/replays",
        "editor",
        "viewer",
      ),
      status: asRole("editor"),
    });
    await user.click(
      await within(stream()).findByRole("button", { name: NAME }),
    );
    await waitFor(() => {
      expect(said()).toContain(EDITOR_FORBIDDEN);
    });
    expect(said()).not.toContain("Couldn't replay");
  });
});

describe("Apps", () => {
  const apps = [app("shop"), app("invoicer"), app("budget")];

  describe.each(WHO)("as %s", (who, mayEdit) => {
    it(`${mayEdit ? "has" : "has no"} Pair an app, and keeps the list`, async () => {
      await renderDashboard({
        path: "/apps",
        apps,
        tokens: [],
        status: as(who),
      });
      expect(
        await screen.findByRole("region", { name: "App list" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: /3 apps/ })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Pair an app" }) !== null,
      ).toBe(mayEdit);
      expect(screen.getByRole("tablist", { name: "View" })).toBeTruthy();
      expect(note() !== null).toBe(!mayEdit);
    });
  });

  it("doesn't open the pairing card from the URL for a viewer", async () => {
    await renderDashboard({
      path: "/apps?pair=true",
      apps,
      tokens: [],
      status: asRole("viewer"),
    });
    await screen.findByRole("region", { name: "App list" });
    expect(
      screen.queryByRole("heading", { name: "Pair a new app" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Create pairing code" }),
    ).toBeNull();
  });

  it("opens the pairing card for an editor", async () => {
    const user = userEvent.setup();
    await renderDashboard({
      path: "/apps",
      apps,
      tokens: [],
      status: asRole("editor"),
    });
    await user.click(
      await screen.findByRole("button", { name: "Pair an app" }),
    );
    expect(
      await screen.findByRole("button", { name: "Create pairing code" }),
    ).toBeTruthy();
  });

  it("says who can pair on an empty hub, and keeps the page's frame", async () => {
    await renderDashboard({
      path: "/apps",
      apps: [],
      tokens: [],
      status: asRole("viewer"),
    });
    expect(await screen.findByText("0 apps")).toBeTruthy();
    expect(
      screen.getByText("An editor or owner can pair one in Settings."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create pairing code" }),
    ).toBeNull();
    expect(note()).toBeTruthy();
  });

  it("shows no controls until the hub has said who is asking", async () => {
    await renderDashboard({
      path: "/apps",
      apps,
      tokens: [],
      status: { hub: undefined },
    });
    await screen.findByRole("region", { name: "App list" });
    expect(screen.queryByRole("button", { name: "Pair an app" })).toBeNull();
    expect(note()).toBeNull();
  });
});

describe("Rules", () => {
  const rules = ruleSetOf([
    aRule("invoice-on-order", "shop.order.paid", "invoicer.create_invoice"),
    aRule("notes-to-crm", "shop.customer.created", "crm.upsert_contact"),
  ]);
  const apps = ["shop", "invoicer", "crm"].map((id) => anApp(id));

  const open = (
    path: string,
    who: Who,
    api = new FakeRulesApi(),
    wrap: (handle: Api) => Api = (h) => h,
  ) =>
    renderDashboard({
      path,
      apps,
      tokens: [],
      rules,
      status: as(who),
      api: wrap(api.handle),
    }).then((view) => ({ ...view, api }));

  const deploy = () =>
    screen.queryByRole("button", { name: /^Deploy from git/ });

  describe.each(WHO)("as %s", (who, mayEdit) => {
    it(`${mayEdit ? "has" : "has no"} New rule, Edit rule and Pause rule`, async () => {
      await open("/rules?rule=invoice-on-order", who);
      await screen.findByRole("heading", {
        level: 2,
        name: "invoice-on-order",
      });
      const has = (name: string) =>
        screen.queryAllByRole("button", { name }).length > 0;
      expect(has("+ New rule")).toBe(mayEdit);
      expect(has("Edit rule")).toBe(mayEdit);
      expect(has("Pause rule")).toBe(mayEdit);
      // What reads stays: the header's numbers, the list, Deploy from git.
      expect(screen.getByText(/rules from git/)).toBeTruthy();
      expect(screen.getAllByRole("option")).toHaveLength(2);
      expect(deploy()).toBeTruthy();
      expect(note() !== null).toBe(!mayEdit);
    });

    it(`${mayEdit ? "has" : "has no"} Edit draft and Discard draft on a draft`, async () => {
      const api = new FakeRulesApi();
      api.drafts = [
        aDraft("invoice-on-order", {
          rule: "invoice-on-order",
          on: "shop.order.paid",
          call: "invoicer.create_invoice",
          map: {},
        }),
      ];
      await open("/rules?rule=invoice-on-order", who, api);
      await screen.findByText(/It runs nothing until it's in git/);
      const has = (name: string) =>
        screen.queryAllByRole("button", { name }).length > 0;
      expect(has("Edit draft")).toBe(mayEdit);
      expect(has("Discard draft")).toBe(mayEdit);
      // The draft bar's switch and Export stay.
      expect(has("Export")).toBe(true);
      expect(screen.getByRole("group", { name: "Version" })).toBeTruthy();
      expect(deploy()).toBeTruthy();
    });

    it(`${mayEdit ? "has" : "has no"} Resume rule and the pin picker on a paused rule`, async () => {
      const api = new FakeRulesApi();
      api.states = [pausedState("invoice-on-order")];
      await open("/rules?rule=invoice-on-order", who, api);
      // The reasons and the held count read for everyone.
      expect(await screen.findByText("Paused automatically")).toBeTruthy();
      expect(
        screen.getByRole("link", { name: "events are waiting" }),
      ).toBeTruthy();
      const has = (name: string) =>
        screen.queryAllByRole("button", { name }).length > 0;
      expect(has("Resume rule")).toBe(mayEdit);
      expect(has("Pin to v3.0.2…")).toBe(mayEdit);
    });

    it(`${mayEdit ? "has" : "has no"} Unpin on a pinned rule`, async () => {
      const api = new FakeRulesApi();
      api.states = [
        aState("invoice-on-order", {
          pins: [
            {
              app: "invoicer",
              version: "3.0.2",
              at: iso(NOW - MIN),
              by: "operator",
            },
          ],
        }),
      ];
      await open("/rules?rule=invoice-on-order", who, api);
      expect(
        await screen.findByText(/^Pinned to invoicer v3\.0\.2/),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Unpin" }) !== null).toBe(
        mayEdit,
      );
    });
  });

  it("keeps the previews for a viewer: the Mapping and Test run tabs", async () => {
    const api = new FakeRulesApi();
    api.preview = () =>
      Response.json(
        aPreview({
          run: {
            input: { billTo: "ada@example.com" },
            missing: [],
            problems: [],
          },
        }),
      );
    await open("/rules?rule=invoice-on-order", "viewer", api);
    // Mapping: the SAMPLE and TYPE columns come from the preview.
    await screen.findByText("SAMPLE");
    expect(screen.getByText("TYPE")).toBeTruthy();
    await waitFor(() => {
      expect(api.previews.length).toBeGreaterThan(0);
    });
    cleanup();

    const test = await open(
      "/rules?rule=invoice-on-order&tab=test",
      "viewer",
      api,
    );
    const box = await screen.findByRole("region", { name: "Input, JSON" });
    await waitFor(() => {
      expect(box.textContent).toContain("billTo");
    });
    expect(test.api.previews.length).toBeGreaterThan(1);
  });

  it("offers no way to start a rule in the empty list, to a viewer", async () => {
    await renderDashboard({
      path: "/rules",
      apps,
      tokens: [],
      rules: ruleSetOf([]),
      status: asRole("viewer"),
      api: new FakeRulesApi().handle,
    });
    expect(
      await screen.findByRole("heading", { name: "No rules yet" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ New rule" })).toBeNull();
    expect(screen.getByRole("link", { name: "How rules work" })).toBeTruthy();
  });

  it("doesn't open a new rule from the URL for a viewer", async () => {
    await open("/rules?new=1", "viewer");
    await screen.findByText(/Select a rule to see its mapping/);
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
    expect(screen.queryByLabelText("Rule id")).toBeNull();
  });

  it("closes an edit when the role drops to viewer, and says so", async () => {
    const user = userEvent.setup();
    const { live } = await open("/rules?rule=invoice-on-order", "editor");
    await user.click(await screen.findByRole("button", { name: "Edit rule" }));
    expect(
      await screen.findByRole("button", { name: "Save draft" }),
    ).toBeTruthy();
    live.set(asRole("viewer"));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "Edit rule" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause rule" })).toBeNull();
    expect(said()).toContain("Your role is now viewer. Editing was closed.");
    expect(note()).toBeTruthy();
    // The rule's detail stays where it was.
    expect(
      screen.getByRole("heading", { level: 2, name: "invoice-on-order" }),
    ).toBeTruthy();
  });

  it("reads a 403 on Pause as the role having changed, and says it in the live region", async () => {
    const user = userEvent.setup();
    await open(
      "/rules?rule=invoice-on-order",
      "editor",
      new FakeRulesApi(),
      (handle) =>
        refusing(
          handle,
          (m, p) => m === "POST" && p.endsWith("/pause"),
          "editor",
          "viewer",
        ),
    );
    await user.click(await screen.findByRole("button", { name: "Pause rule" }));
    expect(await screen.findAllByText(EDITOR_FORBIDDEN)).not.toHaveLength(0);
    expect(screen.queryByText(/Couldn't pause the rule/)).toBeNull();
    await waitFor(() => {
      expect(said()).toContain(EDITOR_FORBIDDEN);
    });
  });

  it("has no axe violations for a viewer's rule, draft and paused rule", async () => {
    const api = new FakeRulesApi();
    api.states = [pausedState("invoice-on-order")];
    api.drafts = [
      aDraft("invoice-on-order", {
        rule: "invoice-on-order",
        on: "shop.order.paid",
        call: "invoicer.create_invoice",
        map: {},
      }),
    ];
    await open("/rules?rule=invoice-on-order", "viewer", api);
    await screen.findByText("Paused automatically");
    await screen.findByText(/It runs nothing until it's in git/);
    expect(note()).toBeTruthy();
    expect(await violations()).toEqual([]);
  });
});

describe("Events", () => {
  const openEvent = async (who: Who, wrap: (h: Api) => Api = (h) => h) => {
    const api = new FakeEventsApi();
    failedBoard(api);
    const view = await renderDashboard({
      path: `/events?event=${eventId(2)}`,
      api: wrap(api.handle),
      status: as(who),
    });
    const detail = await screen.findByRole("region", {
      name: "invoicer.invoice.created",
    });
    // The replay area waits for the rules: let them arrive.
    await waitFor(() => {
      expect(api.requests).toContain("GET /api/v1/rules");
    });
    await within(detail).findByText("Payload");
    return { ...view, api, detail };
  };

  describe.each(WHO)("as %s", (who, mayEdit) => {
    it(`${mayEdit ? "has" : "has no"} Replay now on the detail`, async () => {
      const { detail } = await openEvent(who);
      if (mayEdit)
        expect(
          await within(detail).findByRole("button", { name: "Replay now" }),
        ).toBeTruthy();
      else
        expect(
          within(detail).queryByRole("button", { name: /Replay/ }),
        ).toBeNull();
      // The timeline and the payload read for everyone.
      expect(within(detail).getAllByRole("list").length).toBeGreaterThan(0);
      expect(within(detail).getByText("Payload")).toBeTruthy();
      expect(note() !== null).toBe(!mayEdit);
    });

    it(`${mayEdit ? "has" : "has no"} the batch bar over failed calls`, async () => {
      const api = new FakeEventsApi();
      failedBoard(api);
      await renderDashboard({
        path: "/events?status=failed",
        api: api.handle,
        status: as(who),
      });
      await screen.findAllByRole("option");
      if (mayEdit)
        expect(
          await screen.findByRole("button", { name: "Replay failed calls…" }),
        ).toBeTruthy();
      else {
        expect(
          screen.queryByRole("button", { name: "Replay failed calls…" }),
        ).toBeNull();
        expect(screen.queryByText(/Replay the failed calls/)).toBeNull();
      }
      // The filter and the list stay.
      expect(screen.getByRole("group", { name: "Range" })).toBeTruthy();
    });
  });

  it("says why a Replay now was refused, where its errors show", async () => {
    const user = userEvent.setup();
    const { detail } = await openEvent("editor", (h) =>
      refusing(
        h,
        (m, p) => m === "POST" && p === "/api/v1/replays",
        "editor",
        "viewer",
      ),
    );
    await user.click(
      await within(detail).findByRole("button", { name: "Replay now" }),
    );
    expect(await within(detail).findByText(EDITOR_FORBIDDEN)).toBeTruthy();
    expect(within(detail).queryByText("Couldn't start the replay.")).toBeNull();
  });

  it("says why the batch check was refused", async () => {
    const user = userEvent.setup();
    const api = new FakeEventsApi();
    failedBoard(api);
    await renderDashboard({
      path: "/events?status=failed",
      api: refusing(
        api.handle,
        (m, p) => m === "POST" && p === "/api/v1/replays/plan",
        "editor",
        "viewer",
      ),
      status: asRole("editor"),
    });
    await user.click(
      await screen.findByRole("button", { name: "Replay failed calls…" }),
    );
    expect(await screen.findAllByText(EDITOR_FORBIDDEN)).not.toHaveLength(0);
    expect(screen.queryByText("Couldn't check what to replay.")).toBeNull();
  });

  it("closes the batch bar when the role drops to viewer, and says so", async () => {
    const api = new FakeEventsApi();
    failedBoard(api);
    const { live } = await renderDashboard({
      path: "/events?status=failed",
      api: api.handle,
      status: asRole("editor"),
    });
    await screen.findByRole("button", { name: "Replay failed calls…" });
    live.set(asRole("viewer"));
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Replay failed calls…" }),
      ).toBeNull();
    });
    expect(said()).toContain("Your role is now viewer. Editing was closed.");
  });

  it("has no axe violations for a viewer's event", async () => {
    const { detail } = await openEvent("viewer");
    expect(detail).toBeTruthy();
    expect(await violations()).toEqual([]);
  });
});

describe("Contracts", () => {
  const VERSIONS = ["3.1.0", "3.0.2"];
  const RULES = [
    aRule("expenses-to-budget", "expenses.expense.added", "budget.add_row"),
    aRule("invoice-to-budget", "invoicer.invoice.paid", "budget.add_row"),
  ];
  const budget = anApp("budget", {
    current: {
      app: "budget",
      version: "3.1.0",
      digest: `sha256:9f2c${"0".repeat(56)}41ab`,
      publishedAt: iso(NOW - 18 * MIN),
      actions: 2,
      events: 1,
    },
    contract: {
      version: "3.1.0",
      against: "3.0.2",
      breaking: 4,
      paused: RULES.map((r) => r.rule),
    },
  });

  function board(): FakeContractsApi {
    const api = new FakeContractsApi();
    api.manifests.set(
      "budget",
      VERSIONS.map((v, i): ManifestDetail => ({
        app: "budget",
        version: v,
        digest:
          i === 0
            ? `sha256:9f2c${"0".repeat(56)}41ab`
            : `sha256:${"1".repeat(64)}`,
        publishedAt: iso(NOW - (18 + i * 60 * 24) * MIN),
        actions: 2,
        events: 1,
        manifest: budgetManifest(v),
      })),
    );
    api.compare = (name, from) =>
      name === "budget" ? budgetComparison(from) : undefined;
    api.ruleSet = ruleSetOf(RULES);
    api.states = RULES.map((r) => pausedAt(r.rule, "budget", "3.0.2", 12));
    return api;
  }

  describe.each(WHO)("as %s", (who, mayEdit) => {
    it(`${mayEdit ? "has" : "has no"} the pin button, and keeps the rules that use the app`, async () => {
      const api = board();
      await renderDashboard({
        path: "/contracts/budget",
        apps: [budget],
        api: api.handle,
        status: as(who),
      });
      expect(
        await screen.findByRole("heading", { name: "Rules affected (2)" }),
      ).toBeTruthy();
      expect(
        screen.getAllByText("paused automatically · 12 held"),
      ).toHaveLength(2);
      expect(
        screen.queryByRole("button", { name: "Pin rules to v3.0.2" }) !== null,
      ).toBe(mayEdit);
      expect(note() !== null).toBe(!mayEdit);
    });
  });

  it("has no Unpin on a pinned rule, for a viewer", async () => {
    const api = board();
    await api.handle("/api/v1/rules/expenses-to-budget/pins/budget", {
      method: "PUT",
      body: JSON.stringify({ version: "3.0.2" }),
    });
    await renderDashboard({
      path: "/contracts/budget",
      apps: [budget],
      api: api.handle,
      status: asRole("viewer"),
    });
    expect(await screen.findByText("pinned to v3.0.2 · running")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Unpin" })).toBeNull();
  });

  it("says why a Pin was refused under its rule", async () => {
    const user = userEvent.setup();
    const api = board();
    await renderDashboard({
      path: "/contracts/budget",
      apps: [budget],
      api: refusing(
        api.handle,
        (m, p) => m === "PUT" && p.includes("/pins/"),
        "editor",
        "viewer",
      ),
      status: asRole("editor"),
    });
    await user.click(
      await screen.findByRole("button", { name: "Pin rules to v3.0.2" }),
    );
    expect(await screen.findAllByText(EDITOR_FORBIDDEN)).not.toHaveLength(0);
    expect(screen.queryByText(/^Couldn't pin:/)).toBeNull();
  });
});

describe("Audit log", () => {
  const SWITCH = { name: "Stream audit entries to a webhook" };

  async function open(
    who: Who,
    wrap: (h: Api) => Api = (h) => h,
    saved = false,
  ) {
    const api = new FakeAuditApi();
    if (saved)
      api.webhook = { ...api.webhook, url: "https://logs.acme.io/koopla" };
    api.entries = [ruleApplied(2), entry(1, "settings.changed", {})];
    const view = await renderDashboard({
      path: "/audit",
      api: wrap(api.handle),
      status: as(who),
    });
    // This week's card is the webhook card's neighbour: once it asked, the
    // page has settled.
    await waitFor(() => {
      expect(api.requests.some((r) => r.includes("/api/v1/audit/stats"))).toBe(
        true,
      );
    });
    return { ...view, api };
  }

  describe.each([
    ["viewer", false],
    ["editor", false],
    ["owner", true],
    ["the operator", true],
  ] as const)("as %s", (who, mayStream) => {
    it(`${mayStream ? "has" : "has no"} the webhook card, and ${mayStream ? "reads" : "never asks for"} its settings`, async () => {
      const { api } = await open(who);
      await screen.findByRole("heading", { level: 1, name: "Audit log" });
      if (mayStream)
        expect(await screen.findByRole("switch", SWITCH)).toBeTruthy();
      else {
        expect(screen.queryByRole("switch", SWITCH)).toBeNull();
        expect(
          screen.queryByRole("heading", { name: "Stream to a webhook" }),
        ).toBeNull();
      }
      expect(api.requests.includes("GET /api/v1/audit/webhook")).toBe(
        mayStream,
      );
      // This week stays for everyone, and the page has no note.
      expect(
        await screen.findByRole("region", { name: "This week" }),
      ).toBeTruthy();
      expect(note()).toBeNull();
    });
  });

  it("says why a webhook save was refused, where the card shows its errors", async () => {
    const user = userEvent.setup();
    await open(
      "owner",
      (h) =>
        refusing(
          h,
          (m, p) => m === "PUT" && p === "/api/v1/audit/webhook",
          "owner",
          "editor",
        ),
      true,
    );
    const toggle = await screen.findByRole("switch", SWITCH);
    await waitFor(() => {
      expect(toggle.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(toggle);
    expect(
      await screen.findAllByText(
        "Only owners can do this. Your role is now editor.",
      ),
    ).not.toHaveLength(0);
    expect(screen.queryByText(/^Couldn't save\./)).toBeNull();
  });

  it("takes the card away when an owner is demoted, and says so", async () => {
    const { live } = await open("owner");
    await screen.findByRole("switch", SWITCH);
    live.set(asRole("editor"));
    await waitFor(() => {
      expect(screen.queryByRole("switch", SWITCH)).toBeNull();
    });
    expect(said()).toContain("Your role is now editor. Editing was closed.");
  });
});

describe("Settings › Pairing and tokens", () => {
  const MAILER_URL = "https://mailer.acme.internal/mcp";
  const apps = [
    app("budget"),
    {
      ...app("mailer", "mcp"),
      transport: { kind: "mcp" as const, url: MAILER_URL },
    },
  ];
  const mailer = token(
    "mailer",
    { scopes: ["actions:serve"], createdAt: "2026-12-07T09:00:00.000Z" },
    0xc1a8,
  );

  function board(): FakeHubApi {
    const api = new FakeHubApi();
    api.apps = ["budget", "mailer"];
    api.tokens = [token("budget", {}, 1), mailer];
    return api;
  }

  const open = (who: Who, wrap: (h: Api) => Api = (h) => h) => {
    const api = board();
    return renderDashboard({
      path: "/settings/pairing",
      api: wrap(api.handle),
      apps,
      status: as(who),
    }).then((view) => ({ ...view, api }));
  };

  const table = () => screen.getByRole("table", { name: "App tokens" });

  describe.each(WHO)("as %s", (who, mayEdit) => {
    it(`${mayEdit ? "has" : "has no"} the buttons that change tokens, and keeps the table`, async () => {
      await open(who);
      await within(table()).findByText("budget");
      const has = (name: string | RegExp) =>
        screen.queryAllByRole("button", { name }).length > 0;
      expect(has("Create pairing code")).toBe(mayEdit);
      expect(has("Create CI token")).toBe(mayEdit);
      expect(has(/^Revoke /)).toBe(mayEdit);
      expect(has(/^Set bearer token/)).toBe(mayEdit);
      expect(has(/^Sign in with OAuth/)).toBe(mayEdit);
      // What reads stays: the rows, their scopes, the credential line.
      expect(within(table()).getByText("kpl_live_0001…")).toBeTruthy();
      expect(within(table()).getByText("kpl_live_c1a8…")).toBeTruthy();
      expect(screen.getByText("2 active")).toBeTruthy();
      expect(screen.getByText("koopla pair --code KPL-•••-•••")).toBeTruthy();
      expect(note() !== null).toBe(!mayEdit);
    });
  });

  it("says why Create pairing code was refused, on the card", async () => {
    const user = userEvent.setup();
    const { api } = await open("editor", (h) =>
      refusing(
        h,
        (m, p) => m === "POST" && p === "/api/v1/pairing-codes",
        "editor",
        "viewer",
      ),
    );
    await user.click(
      await screen.findByRole("button", { name: "Create pairing code" }),
    );
    const alert = await screen.findByText(EDITOR_FORBIDDEN, {
      selector: '[role="alert"]',
    });
    expect(alert).toBeTruthy();
    expect(api.requests).not.toContain("POST /api/v1/pairing-codes");
  });

  it("says why Revoke was refused, in the confirmation", async () => {
    const user = userEvent.setup();
    await open("editor", (h) =>
      refusing(h, (m) => m === "DELETE", "editor", "viewer"),
    );
    await within(table()).findByText("budget");
    const [first] = screen.getAllByRole("button", { name: /^Revoke / });
    if (first === undefined) throw new Error("no Revoke button");
    await user.click(first);
    await user.click(
      await screen.findByRole("button", { name: "Revoke token" }),
    );
    expect(
      await screen.findByText(EDITOR_FORBIDDEN, { selector: '[role="alert"]' }),
    ).toBeTruthy();
  });

  it("says why Create token was refused, in the panel", async () => {
    const user = userEvent.setup();
    await open("editor", (h) =>
      refusing(
        h,
        (m, p) => m === "POST" && p === "/api/v1/tokens",
        "editor",
        "viewer",
      ),
    );
    await within(table()).findByText("budget");
    await user.click(screen.getByRole("button", { name: "Create CI token" }));
    const panel = await screen.findByRole("region", { name: /CI token/ });
    await user.selectOptions(
      within(panel).getByRole("combobox", { name: "App" }),
      "budget",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Create token" }),
    );
    expect(
      await within(panel).findByText(EDITOR_FORBIDDEN, {
        selector: '[role="alert"]',
      }),
    ).toBeTruthy();
  });

  it("takes the pairing card's button away when the role drops, and says so", async () => {
    const { live } = await open("editor");
    await screen.findByRole("button", { name: "Create pairing code" });
    live.set(asRole("viewer"));
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Create pairing code" }),
      ).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Create CI token" }),
    ).toBeNull();
    expect(said()).toContain("Your role is now viewer. Editing was closed.");
    expect(note()).toBeTruthy();
  });

  it("has no axe violations for a viewer's page", async () => {
    await open("viewer");
    await within(table()).findByText("budget");
    expect(note()).toBeTruthy();
    expect(await violations()).toEqual([]);
  });
});

describe("the note", () => {
  it("is not a live region, and sits under the page's subtitle", async () => {
    await renderDashboard({
      path: "/events",
      api: new FakeEventsApi().handle,
      status: asRole("viewer"),
    });
    const line = await screen.findByText(NOTE);
    expect(line.closest('[role="status"]')).toBeNull();
    expect(line.closest("p")?.previousElementSibling?.tagName).toBe("P");
    expect(
      screen.getByRole("heading", { level: 1 }).parentElement?.contains(line),
    ).toBe(true);
    await act(() => Promise.resolve());
  });
});
