// The Audit page (BORG-411 spec §1–§10), on the whole dashboard with a fake
// hub API.
import type { AuditEntry } from "@koopla/spec/types";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../src/api/queries.js";
import {
  appPaired,
  codeCreated,
  contractPublished,
  entry,
  linkCreated,
  linkRevoked,
  operatorCreated,
  ruleApplied,
  rulePaused,
  tokenRevoked,
} from "./audit-data.js";
import { BOARD_FINDINGS } from "../e2e/audit-fixtures.js";
import { NOW } from "./data.js";
import { FakeAuditApi, problem } from "./hub-api.js";
import { renderDashboard } from "./render.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
/** A 500 is retried once, a second later. */
const SLOW = { timeout: 3_000 };

let hub: FakeAuditApi;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  hub = new FakeAuditApi();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const at = (ago: number) => new Date(NOW - ago).toISOString();

/**
 * An IntersectionObserver that reports its target in view at once, as a
 * footer within reach is. jsdom has none.
 */
function scrolledToFooter(): { margins: string[] } {
  const seen = { margins: [] as string[] };
  class InView {
    constructor(
      private readonly callback: (
        records: { isIntersecting: boolean }[],
      ) => void,
      options?: { rootMargin?: string },
    ) {
      seen.margins.push(options?.rootMargin ?? "");
    }
    private on = true;
    observe() {
      queueMicrotask(() => {
        if (this.on) this.callback([{ isIntersecting: true }]);
      });
    }
    disconnect() {
      this.on = false;
    }
  }
  vi.stubGlobal("IntersectionObserver", InView);
  return seen;
}

/** Six entries over two days, newest first by seq. */
function board(): AuditEntry[] {
  hub.entries = [
    contractPublished(6, undefined, { at: at(10 * MIN) }),
    ruleApplied(5, { at: at(HOUR) }),
    appPaired(4),
    codeCreated(3),
    tokenRevoked(2),
    operatorCreated(1),
  ].map((e, i) =>
    i < 2 ? e : { ...e, at: at(i === 5 ? 26 * HOUR : 2 * HOUR + i * MIN) },
  );
  return hub.entries;
}

const open = (path = "/audit") => renderDashboard({ path, api: hub.handle });
const log = () => screen.getByRole("region", { name: "Audit log" });
const auditRequests = () =>
  hub.requests.filter((r) => /^GET \/api\/v1\/audit(\?|$)/.test(r));
const lastList = () => auditRequests().at(-1) ?? "";

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

describe("the log (spec §2, §3)", () => {
  it("shows each entry under its day, with its sentence and tag", async () => {
    board();
    await open();
    await screen.findByText(/published contract/);
    const days = within(log()).getAllByRole("heading", { level: 2 });
    expect(days.map((h) => h.textContent)).toEqual(["Today", "Yesterday"]);
    const items = within(log()).getAllByRole("listitem");
    expect(items).toHaveLength(6);
    expect(items[0]?.textContent).toContain("budget published contract v3.1.0");
    expect(items[1]?.textContent).toContain(
      "Operator deployed 2 rule changes from main@4f2a91c",
    );
    expect(
      within(log()).getAllByRole("button", { name: "Show only rule changes" }),
    ).toHaveLength(1);
    expect(
      within(log()).getByText("That's every entry since the log began."),
    ).toBeTruthy();
    expect(await violations()).toEqual([]);
  });

  it("names a link 'Link ada', its name in <bdi>, with its own avatar (§2, §3.15)", async () => {
    hub.entries = [
      { ...linkRevoked(2, "link"), at: at(10 * MIN) },
      { ...linkCreated(1), at: at(20 * MIN) },
    ];
    await open();
    const sentence = await screen.findByText(/linked a local hub/);
    const item = sentence.closest("li");
    if (!item) throw new Error("no entry");
    expect(item.textContent).toContain("Link ada linked a local hub");
    const name = within(item).getByText("ada", { selector: "bdi" });
    expect(name.parentElement?.textContent).toBe("Link ada");
    const avatar = item.querySelector('[aria-hidden="true"]');
    expect(avatar?.textContent).toBe("A");
    expect(avatar?.className).toContain("border-border-control");
    const items = within(log()).getAllByRole("listitem");
    expect(items[0]?.textContent).toContain("Link ada unlinked its local hub");
    expect(
      within(log()).getAllByRole("button", { name: "Show only link changes" }),
    ).toHaveLength(2);
    const group = screen.getByRole("group", { name: "Who made the change" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Everyone", "People", "Apps", "Hub"]);
    expect(await violations()).toEqual([]);
  });

  it("opens and closes Details, which end with the entry and its hash", async () => {
    board();
    await open();
    const item = (await screen.findByText(/deployed 2 rule changes/)).closest(
      "li",
    );
    if (!item) throw new Error("no entry");
    const details = within(item).getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(details);
    expect(details.textContent).toBe("Hide details");
    expect(details.getAttribute("aria-expanded")).toBe("true");
    const box = document.getElementById(
      details.getAttribute("aria-controls") ?? "",
    );
    expect(box?.textContent).toContain("revision8, based on 7");
    expect(box?.textContent).toContain(`entry#5 · ${ruleApplied(5).id}`);
    expect(box?.textContent).toContain("hash5e8848a1c0d2…");
    expect(
      within(item).getByRole("button", { name: "Copy hash" }),
    ).toBeTruthy();
    expect(await violations()).toEqual([]);
    await userEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows a pause and its breaking contract as on the board (ADR-0022 §9)", async () => {
    hub.entries = [
      rulePaused(8, undefined, { at: at(9 * MIN) }),
      contractPublished(
        7,
        {
          version: "3.1.0",
          previous: "3.0.2",
          breaking: 4,
          findings: BOARD_FINDINGS,
        },
        { at: at(10 * MIN) },
      ),
    ];
    await open("/audit?app=budget");
    await screen.findByText(/with 4 breaking changes/);
    const [paused, published] = within(log()).getAllByRole("listitem");
    if (!paused || !published) throw new Error("no entries");
    expect(paused.textContent).toContain(
      "Hub paused rules expenses-to-budget and invoice-to-budget automatically",
    );
    await userEvent.click(
      within(paused).getByRole("button", { name: "Details" }),
    );
    await userEvent.click(
      within(published).getByRole("button", { name: "Details" }),
    );
    expect(paused.textContent).toContain(
      "reasonbudget contract v3.1.0 breaks them",
    );
    expect(paused.textContent).toContain(
      "resumewhen the contract passes, or pin to v3.0.2",
    );
    expect(published.textContent).toContain(
      "breakingadd_row › output.amount  number → string",
    );
    expect(await violations()).toEqual([]);
  });

  it("describes each Details button by its entry's sentence", async () => {
    board();
    await open();
    await screen.findByText(/deployed 2 rule changes/);
    const buttons = within(log()).getAllByRole("button", { name: "Details" });
    const described = buttons.map(
      (b) =>
        document.getElementById(b.getAttribute("aria-describedby") ?? "")
          ?.textContent,
    );
    expect(described[1]).toContain("deployed 2 rule changes");
  });

  it("adds live entries at the top, keeping open Details open", async () => {
    board();
    const { queryClient } = await open();
    const items = () => within(log()).getAllByRole("listitem");
    await screen.findByText(/deployed 2 rule changes/);
    // The first page's entries rise in, 30 ms apart.
    expect(items()[1]?.className).toContain("animate-entry");
    expect(items()[1]?.style.animationDelay).toBe("30ms");
    const second = items()[1];
    if (!second) throw new Error("no entry");
    await userEvent.click(
      within(second).getByRole("button", { name: "Details" }),
    );
    hub.entries = [{ ...tokenRevoked(7), at: at(MIN) }, ...hub.entries];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.audit });
    });
    await waitFor(() => {
      expect(items()).toHaveLength(7);
    });
    expect(items()[0]?.textContent).toContain("revoked the token");
    expect(items()[0]?.className).toContain("animate-entry");
    expect(items()[1]?.className).not.toContain("animate-entry");
    expect(
      within(log()).getAllByRole("button", { name: "Hide details" }),
    ).toHaveLength(1);
  });

  it("doesn't animate after a filter change", async () => {
    board();
    await open();
    await screen.findByText(/deployed 2 rule changes/);
    await userEvent.click(screen.getByRole("button", { name: "People" }));
    await waitFor(() => {
      expect(within(log()).getAllByRole("listitem")).toHaveLength(3);
    });
    for (const li of within(log()).getAllByRole("listitem"))
      expect(li.className).not.toContain("animate-entry");
  });

  it("folds a list of more than 10 under Show all", async () => {
    const removed = Array.from(
      { length: 40 },
      (_, i) => `old-rule-${String(i)}`,
    );
    hub.entries = [
      entry(1, "rule.applied", {
        added: [],
        changed: [],
        removed,
        unchanged: 0,
      }),
    ];
    await open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Details" }),
    );
    expect(screen.queryByText("old-rule-10")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show all 40" }));
    expect(screen.getByText("old-rule-39")).toBeTruthy();
  });

  it("opens the one entry an exact id search finds", async () => {
    board();
    await open(`/audit?q=${ruleApplied(5).id}`);
    const details = await screen.findByRole("button", { name: "Hide details" });
    expect(details.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows a detail that can't be read as danger", async () => {
    hub.entries = [{ ...ruleApplied(9), detail: null }];
    await open();
    expect(await screen.findByText(/made a rule change/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(
      screen.getByText(
        "can't be read. koopla audit verify reports this entry.",
      ),
    ).toBeTruthy();
  });
});

describe("filters (spec §4)", () => {
  it("the chips set actor, one always pressed", async () => {
    board();
    const { router } = await open();
    await screen.findByText(/published contract/);
    const group = screen.getByRole("group", { name: "Who made the change" });
    const pressed = () =>
      within(group)
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true")
        .map((b) => b.textContent);
    expect(pressed()).toEqual(["Everyone"]);
    await userEvent.click(
      within(group).getByRole("button", { name: "People" }),
    );
    await waitFor(() => {
      expect(lastList()).toBe("GET /api/v1/audit?actor=operator%2Cmember");
    });
    expect(pressed()).toEqual(["People"]);
    expect(router.state.location.search).toEqual({ actor: "operator,member" });
    await userEvent.click(
      within(group).getByRole("button", { name: "Everyone" }),
    );
    expect(router.state.location.search).toEqual({});
  });

  it("search sets q after typing stops, and Escape clears it", async () => {
    board();
    const { router } = await open();
    await screen.findByText(/published contract/);
    const box = screen.getByRole("searchbox", { name: "Search the audit log" });
    expect(box.getAttribute("title")).toBe(
      "Finds app and rule ids, versions, commits, scopes, and entry or token ids.",
    );
    await userEvent.type(box, "4f2a91c");
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ q: "4f2a91c" });
    });
    expect(lastList()).toBe("GET /api/v1/audit?q=4f2a91c");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
  });

  it("a tag sets kind and an app sets app, shown in the filter row", async () => {
    board();
    const { router } = await open();
    await screen.findByText(/published contract/);
    await userEvent.click(
      within(log()).getByRole("button", { name: "Show only rule changes" }),
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ kind: "rule" });
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Details" }),
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: "Show only changes that involve shop",
      }),
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        kind: "rule",
        app: "shop",
      });
    });
    expect(lastList()).toBe("GET /api/v1/audit?kind=rule&app=shop");
    const row = screen.getByRole("button", {
      name: "Remove filter: kind rule",
    }).parentElement;
    expect(row?.textContent).toBe(
      "Onlyrule×changesthat involveshop×Clear filters",
    );
    expect(await violations()).toEqual([]);
  });

  it("a tag and an app button keep focus while the list filters (§10)", async () => {
    board();
    const { router } = await open();
    await screen.findByText(/published contract/);
    const [tag] = within(log()).getAllByRole("button", {
      name: "Show only rule changes",
    });
    tag?.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ kind: "rule" });
    });
    await waitFor(() => {
      expect(log().getAttribute("aria-busy")).toBe("false");
    });
    expect(document.activeElement).toBe(tag);
    expect(tag?.isConnected).toBe(true);
    const entry = tag?.closest("li");
    if (!entry) throw new Error("no entry");
    within(entry).getByRole("button", { name: "Details" }).focus();
    await userEvent.keyboard("{Enter}");
    const app = within(entry).getByRole("button", {
      name: "Show only changes that involve shop",
    });
    app.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        kind: "rule",
        app: "shop",
      });
    });
    await waitFor(() => {
      expect(log().getAttribute("aria-busy")).toBe("false");
    });
    expect(document.activeElement).toBe(app);
  });

  it("removing a chip moves focus to the next, then to search", async () => {
    board();
    const { router } = await open("/audit?kind=rule&app=shop");
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove filter: kind rule" }),
    );
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Remove filter: app shop",
      );
    });
    expect(router.state.location.search).toEqual({ app: "shop" });
    await userEvent.click(
      screen.getByRole("button", { name: "Remove filter: app shop" }),
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("searchbox", { name: "Search the audit log" }),
      );
    });
  });

  it("Clear filters in the row clears kind and app only", async () => {
    board();
    const { router } = await open(
      "/audit?actor=operator%2Cmember&kind=rule&app=shop",
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        actor: "operator,member",
      });
    });
  });

  it("People covers members: the hub gets operator,member, and the other chips stay single", async () => {
    board();
    await open("/audit?actor=operator%2Cmember");
    await screen.findByText(/deployed 2 rule changes/);
    expect(lastList()).toBe("GET /api/v1/audit?actor=operator%2Cmember");
    expect(
      screen
        .getAllByRole("button", { pressed: true })
        .map((b) => b.textContent),
    ).toEqual(["People"]);
    await userEvent.click(screen.getByRole("button", { name: "Apps" }));
    await waitFor(() => {
      expect(lastList()).toBe("GET /api/v1/audit?actor=app");
    });
    await userEvent.click(screen.getByRole("button", { name: "Hub" }));
    await waitFor(() => {
      expect(lastList()).toBe("GET /api/v1/audit?actor=hub");
    });
  });

  it("an older link with actor=operator still means People", async () => {
    board();
    const { router } = await open("/audit?actor=operator");
    await screen.findByText(/deployed 2 rule changes/);
    expect(lastList()).toBe("GET /api/v1/audit?actor=operator%2Cmember");
    expect(
      screen
        .getAllByRole("button", { pressed: true })
        .map((b) => b.textContent),
    ).toEqual(["People"]);
    expect(router.state.location.search).toEqual({ actor: "operator,member" });
  });

  it("drops what the page doesn't know from the URL", async () => {
    board();
    const { router } = await open("/audit?actor=people&kind=access&app=Shop");
    await screen.findByText(/published contract/);
    expect(lastList()).toBe("GET /api/v1/audit");
    expect(screen.queryByRole("button", { name: /^Remove filter/ })).toBeNull();
    expect(
      screen
        .getAllByRole("button", { pressed: true })
        .map((b) => b.textContent),
    ).toEqual(["Everyone"]);
    // The next change writes the URL without them.
    await userEvent.click(screen.getByRole("button", { name: "Hub" }));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ actor: "hub" });
    });
  });

  it("says how many changes show after a filter change", async () => {
    board();
    await open();
    await screen.findByText(/published contract/);
    await userEvent.click(screen.getByRole("button", { name: "Hub" }));
    await waitFor(() => {
      expect(screen.getByText("1 change", { selector: "div" })).toBeTruthy();
    });
  });
});

describe("export (spec §7)", () => {
  it("links to the export with the page's filters", async () => {
    board();
    await open("/audit?actor=app&kind=contract");
    const link = await screen.findByRole("link", {
      name: "Export filtered CSV",
    });
    expect(link.getAttribute("href")).toBe(
      "/api/v1/audit/export?actor=app&kind=contract",
    );
    expect(link.hasAttribute("download")).toBe(true);
    expect(link.getAttribute("title")).toBe(
      "Only the entries that match. Export with no filter for a copy you can verify.",
    );
  });

  it("names the file for 4 seconds after a click", async () => {
    board();
    await open();
    const link = await screen.findByRole("link", { name: "Export CSV" });
    expect(link.getAttribute("href")).toBe("/api/v1/audit/export");
    link.addEventListener("click", (e) => {
      e.preventDefault();
    });
    await userEvent.click(link);
    expect(link.textContent).toBe("✓ audit-2026-12-06.csv");
    expect(screen.getByText("Downloading audit-2026-12-06.csv")).toBeTruthy();
  });
});

describe("states (spec §8)", () => {
  it("an empty log disables the chips, search and export", async () => {
    hub.stats = {
      ...hub.stats,
      total: 0,
      byActor: { operator: 0, member: 0, app: 0, hub: 0, link: 0 },
    };
    await open();
    expect(
      await screen.findByRole("heading", { name: "No changes yet" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Everyone" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("searchbox", { name: "Search the audit log" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Export CSV" })).toHaveProperty(
      "disabled",
      true,
    );
    const week = screen.getByRole("heading", {
      name: "This week",
    }).parentElement;
    await waitFor(() => {
      expect(week?.textContent).toContain("0 changesPeople0Apps0Hub0");
    });
    expect(await violations()).toEqual([]);
  });

  it("nothing matches, with Clear filters for everything", async () => {
    board();
    const { router } = await open("/audit?actor=hub&kind=rule");
    expect(await screen.findByText("Nothing matches.")).toBeTruthy();
    await userEvent.click(
      within(log()).getAllByRole("button", { name: "Clear filters" }).at(-1) ??
        document.body,
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
  });

  it("a search with no match says what search finds", async () => {
    board();
    await open("/audit?q=invoice%20paid");
    expect(
      await screen.findByText('No changes match "invoice paid".'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Search finds ids, versions and commits, not the words in each line.",
      ),
    ).toBeTruthy();
  });

  it("an app that has no changes", async () => {
    board();
    await open("/audit?app=old-crm");
    expect(
      await screen.findByText('No changes involve "old-crm".'),
    ).toBeTruthy();
  });

  it("keeps reading short pages, then gives up after 10", async () => {
    hub.entries = Array.from({ length: 30 }, (_, i) =>
      ruleApplied(i + 1, { apps: ["shop"] }),
    );
    hub.scan = 2;
    await open("/audit?app=crm");
    expect(
      await screen.findByText("No match in the newest 50,000 entries."),
    ).toBeTruthy();
    expect(auditRequests()).toHaveLength(10);
    await userEvent.click(
      screen.getByRole("button", { name: "Search further" }),
    );
    expect(await screen.findByText('No changes involve "crm".')).toBeTruthy();
    expect(auditRequests()).toHaveLength(15);
  });

  it("an error with nothing shown, then Retry", async () => {
    board();
    hub.listAnswer = problem(500, "internal", "database is locked");
    await open();
    expect(
      await screen.findByText("Couldn't load the audit log.", undefined, SLOW),
    ).toBeTruthy();
    hub.listAnswer = undefined;
    await userEvent.click(within(log()).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/published contract/)).toBeTruthy();
  });

  it("loads older entries as the footer nears, one page at a time", async () => {
    hub.entries = Array.from({ length: 120 }, (_, i) => tokenRevoked(i + 1));
    const seen = scrolledToFooter();
    await open();
    await waitFor(() => {
      expect(within(log()).getAllByRole("listitem")).toHaveLength(120);
    });
    expect(auditRequests()).toEqual([
      "GET /api/v1/audit",
      "GET /api/v1/audit?before=71",
      "GET /api/v1/audit?before=21",
    ]);
    expect(seen.margins).toContain("600px");
    expect(
      screen.getByText("That's every entry since the log began."),
    ).toBeTruthy();
  });

  it("says when older entries failed, and loads them on Retry", async () => {
    hub.entries = Array.from({ length: 60 }, (_, i) => tokenRevoked(i + 1));
    hub.olderAnswer = problem(500, "internal", "x");
    scrolledToFooter();
    await open();
    await waitFor(() => {
      expect(screen.getByText("Couldn't load older entries.")).toBeTruthy();
    }, SLOW);
    hub.olderAnswer = undefined;
    await userEvent.click(within(log()).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(within(log()).getAllByRole("listitem")).toHaveLength(60);
    });
    expect(
      screen.getByText("That's every entry since the log began."),
    ).toBeTruthy();
  });

  it("says No older entries match at the end of a filtered list", async () => {
    board();
    await open("/audit?actor=operator");
    expect(await screen.findByText("No older entries match.")).toBeTruthy();
  });
});

describe("members in the log (spec §3.18, §3.19)", () => {
  const MIRA = {
    id: "mem_0123456789abcdef",
    name: "Mira K.",
    email: "mira@acme.io",
  };
  const byMira = (seq: number, action: string, detail: AuditEntry["detail"]) =>
    entry(seq, action, detail, {
      actor: "member",
      member: MIRA,
      token: "tok_5a1f0c3d9e7b2a48",
      at: at(seq * MIN),
    });

  it("shows the member by name with their initials, and filters by kind", async () => {
    hub.entries = [
      byMira(3, "member.removed", {
        member: "mem_x",
        email: "jonas@acme.io",
        role: "editor",
        revoked: ["tok_1"],
      }),
      byMira(2, "settings.changed", {
        setting: "events.retention",
        before: 7,
        after: 30,
      }),
      byMira(1, "member.invited", {
        invite: "inv_a",
        email: "jonas@acme.io",
        role: "viewer",
        expiresAt: "2026-12-20T15:30:00.000Z",
      }),
    ];
    await open();
    await screen.findByText(/removed/);
    const items = screen
      .getAllByRole("listitem")
      .filter((i) => i.textContent.includes("Mira K."));
    // The hidden ", " after a sentence is for screen readers' list reading.
    expect(
      items.map((i) => i.querySelector("p")?.textContent.replace(/, $/, "")),
    ).toEqual([
      "Mira K. removed jonas@acme.io, an editor",
      "Mira K. changed event retention from 7 to 30 days",
      "Mira K. invited jonas@acme.io as a viewer",
    ]);
    const [first] = items;
    if (!first) throw new Error("no entry");
    const avatar = within(first).getByText("MK");
    expect(avatar.getAttribute("aria-hidden")).toBe("true");
    expect(avatar.className).toContain("rounded-circle");
    expect(avatar.className).toContain("bg-border-control");
    // A removed member is routine: the tag is not danger.
    const tag = within(first).getByRole("button", {
      name: "Show only member changes",
    });
    expect(tag.className).not.toContain("text-status-danger");
    await userEvent.click(
      within(first).getByRole("button", { name: "Details" }),
    );
    const box = first.querySelector("[id]:not(p)");
    expect(box?.textContent).toContain("byMira K. · mira@acme.io");
    expect(box?.textContent).toContain("revokedtok_1");
    expect(await violations()).toEqual([]);
  });

  it("says A member for one the hub doesn't know", async () => {
    hub.entries = [
      entry(
        1,
        "rule.applied",
        { added: [], changed: ["a"], removed: [] },
        {
          actor: "member",
          member: null,
          token: "tok_5a1f0c3d9e7b2a48",
        },
      ),
    ];
    await open();
    expect(
      await screen.findByText("A member", { selector: "bdi" }),
    ).toBeTruthy();
  });

  it("People finds members' entries", async () => {
    hub.entries = [
      byMira(2, "member.invited", { email: "jonas@acme.io", role: "viewer" }),
      entry(
        1,
        "rule.applied",
        { added: [], changed: ["a"], removed: [] },
        {
          actor: "app",
          app: "shop",
          apps: ["shop"],
        },
      ),
    ];
    await open("/audit?actor=operator%2Cmember");
    await screen.findByText(/invited/);
    expect(screen.queryByText(/rule change/)).toBeNull();
  });
});

describe("this week (spec §5)", () => {
  it("shows the total and each part", async () => {
    board();
    await open();
    const card = (await screen.findByRole("heading", { name: "This week" }))
      .parentElement;
    if (!card) throw new Error("no card");
    expect(await within(card).findByText("41")).toBeTruthy();
    expect(card.textContent).toContain("People23");
    expect(card.textContent).toContain("Apps11");
    expect(card.textContent).toContain("Hub7");
    expect(
      hub.requests.some((r) => r.startsWith("GET /api/v1/audit/stats?since=")),
    ).toBe(true);
  });

  it("shows only the board's three parts in a week with no link entries", async () => {
    board();
    await open();
    const card = (await screen.findByRole("heading", { name: "This week" }))
      .parentElement;
    if (!card) throw new Error("no card");
    await within(card).findByText("41");
    expect(card.textContent).not.toContain("Links");
    expect(card.querySelectorAll("li")).toHaveLength(3);
  });

  it("adds a Links part, after Hub, in a week that has link entries", async () => {
    board();
    hub.stats = {
      ...hub.stats,
      total: 45,
      byActor: { operator: 23, member: 0, app: 11, hub: 7, link: 4 },
    };
    await open();
    const card = (await screen.findByRole("heading", { name: "This week" }))
      .parentElement;
    if (!card) throw new Error("no card");
    expect(await within(card).findByText("45")).toBeTruthy();
    expect(card.textContent).toContain("People23Apps11Hub7Links4");
    const bar = card.querySelector("[aria-hidden='true'].flex");
    expect(bar?.children).toHaveLength(4);
    expect(bar?.children[3]?.className).toContain("bg-border-control");
  });

  it("counts the members in People", async () => {
    board();
    hub.stats = {
      ...hub.stats,
      total: 46,
      byActor: { operator: 23, member: 5, app: 11, hub: 7, link: 0 },
    };
    await open();
    const card = (await screen.findByRole("heading", { name: "This week" }))
      .parentElement;
    if (!card) throw new Error("no card");
    expect(await within(card).findByText("46")).toBeTruthy();
    expect(card.textContent).toContain("People28");
    expect(card.textContent).toContain("Apps11");
    expect(card.textContent).toContain("Hub7");
  });

  it("shows People from members alone", async () => {
    board();
    hub.stats = {
      ...hub.stats,
      total: 3,
      byActor: { operator: 0, member: 3, app: 0, hub: 0, link: 0 },
    };
    await open();
    const card = (await screen.findByRole("heading", { name: "This week" }))
      .parentElement;
    if (!card) throw new Error("no card");
    await waitFor(() => {
      expect(card.textContent).toContain("People3");
    });
    expect(card.textContent).toContain("Apps0");
  });

  it("says when it couldn't load", async () => {
    board();
    hub.statsAnswer = problem(500, "internal", "x");
    await open();
    expect(
      await screen.findByText(
        "Couldn't load this week's numbers.",
        undefined,
        SLOW,
      ),
    ).toBeTruthy();
  });
});

describe("the webhook (spec §6)", () => {
  const theSwitch = () =>
    screen.getByRole("switch", { name: "Stream audit entries to a webhook" });

  it("asks for an endpoint the first time, and checks it before saving", async () => {
    board();
    await open();
    await waitFor(() => {
      expect(theSwitch().getAttribute("aria-disabled")).toBe("false");
    });
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
    await userEvent.click(theSwitch());
    expect(theSwitch().getAttribute("aria-checked")).toBe("true");
    const field = screen.getByLabelText("Endpoint");
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
    expect(hub.saved).toEqual([]);
    await userEvent.type(field, "logs.acme.io");
    await userEvent.click(
      screen.getByRole("button", { name: "Start streaming" }),
    );
    expect(
      screen.getByText("Enter a full address that starts with https://."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(hub.saved).toEqual([]);
    await userEvent.clear(field);
    await userEvent.type(field, "https://logs.acme.io/koopla{Enter}");
    await waitFor(() => {
      expect(hub.saved).toEqual([
        { url: "https://logs.acme.io/koopla", enabled: true },
      ]);
    });
    expect(
      await screen.findByText("Streaming · the next change is sent first"),
    ).toBeTruthy();
    expect(await violations()).toEqual([]);
  });

  it("turning off the first time drops the draft, and saves nothing", async () => {
    board();
    await open();
    await waitFor(() => {
      expect(theSwitch().getAttribute("aria-disabled")).toBe("false");
    });
    await userEvent.click(theSwitch());
    await userEvent.type(screen.getByLabelText("Endpoint"), "https://x.io");
    await userEvent.click(theSwitch());
    expect(screen.queryByLabelText("Endpoint")).toBeNull();
    expect(hub.saved).toEqual([]);
  });

  it("turns on at once with a saved URL, and off again", async () => {
    board();
    hub.webhook = { ...hub.webhook, url: "https://logs.acme.io/koopla" };
    await open();
    await waitFor(() => {
      expect(theSwitch().getAttribute("aria-disabled")).toBe("false");
    });
    await userEvent.click(theSwitch());
    await waitFor(() => {
      expect(hub.saved).toEqual([
        { url: "https://logs.acme.io/koopla", enabled: true },
      ]);
    });
    expect(screen.getByLabelText<HTMLInputElement>("Endpoint").value).toBe(
      "https://logs.acme.io/koopla",
    );
    await userEvent.click(theSwitch());
    await waitFor(() => {
      expect(hub.saved.at(-1)).toEqual({
        url: "https://logs.acme.io/koopla",
        enabled: false,
      });
    });
    await waitFor(() => {
      expect(screen.queryByLabelText("Endpoint")).toBeNull();
    });
  });

  it("edits the URL with Save and Cancel, and Escape puts it back", async () => {
    board();
    hub.webhook = {
      ...hub.webhook,
      url: "https://logs.acme.io/koopla",
      enabled: true,
      state: "live",
      lastSentAt: at(18 * MIN),
    };
    await open();
    const field = await screen.findByLabelText<HTMLInputElement>("Endpoint");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    await userEvent.clear(field);
    await userEvent.type(field, "http://logs.example.org/k");
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(
      screen.getByText(
        "The hub sends to plain http only on localhost, unless it runs with --allow-http-apps.",
      ),
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(field.value).toBe("https://logs.acme.io/koopla");
    await userEvent.clear(field);
    await userEvent.type(field, "https://logs.example.org/k");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(hub.saved).toEqual([
        { url: "https://logs.example.org/k", enabled: true },
      ]);
    });
  });

  it("puts what is saved back when a save fails", async () => {
    board();
    hub.webhook = {
      ...hub.webhook,
      url: "https://logs.acme.io/koopla",
      enabled: true,
      state: "live",
    };
    hub.saveAnswer = problem(422, "query_invalid", "bad");
    await open();
    const field = await screen.findByLabelText<HTMLInputElement>("Endpoint");
    await userEvent.clear(field);
    await userEvent.type(field, "https://other.io/x{Enter}");
    expect(
      await screen.findByText("Couldn't save. query_invalid"),
    ).toBeTruthy();
    expect(field.value).toBe("https://logs.acme.io/koopla");
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
  });

  it.each([
    [
      { state: "live", behind: 0, lastSentAt: null },
      "Streaming · the next change is sent first",
      undefined,
    ],
    [
      { state: "live", behind: 3, lastSentAt: null },
      "Sending · 3 entries to go",
      undefined,
    ],
    [
      {
        state: "failing",
        sentSeq: 1201,
        behind: 3,
        failingSince: at(16 * MIN),
        lastError: { code: "http_status", httpStatus: 503 },
      },
      "Can't deliver entry #1202 · failing since 15:04",
      "The endpoint answered HTTP 503. 3 entries are waiting. The hub keeps trying, at least once an hour, and sends them in order.",
    ],
    [
      {
        state: "failing",
        behind: 1,
        failingSince: at(16 * MIN),
        lastError: { code: "unreachable" },
      },
      "Can't deliver entry #1 · failing since 15:04",
      "The endpoint didn't answer. 1 entry is waiting. The hub keeps trying, at least once an hour, and sends them in order.",
    ],
    [
      {
        state: "failing",
        behind: 1,
        failingSince: at(16 * MIN),
        lastError: { code: "timeout" },
      },
      "Can't deliver entry #1 · failing since 15:04",
      "The endpoint took longer than 10 s to answer. 1 entry is waiting. The hub keeps trying, at least once an hour, and sends them in order.",
    ],
    [
      {
        state: "failing",
        behind: 1,
        failingSince: at(16 * MIN),
        lastError: { code: "url_not_allowed" },
      },
      "Can't deliver entry #1 · failing since 15:04",
      "The hub isn't allowed to call this address. It never calls private network addresses, and calls plain http only on localhost. 1 entry is waiting. The hub keeps trying, at least once an hour, and sends them in order.",
    ],
  ] as const)("status %#", async (patch, line, why) => {
    board();
    hub.webhook = {
      ...hub.webhook,
      url: "https://logs.acme.io/koopla",
      enabled: true,
      ...patch,
    };
    await open();
    // Times are local: the test's zone may differ from the hub's.
    const local = new Date(NOW - 16 * MIN);
    const hm = `${String(local.getHours()).padStart(2, "0")}:${String(local.getMinutes()).padStart(2, "0")}`;
    expect(
      (await screen.findAllByText(line.replace("15:04", hm))).length,
    ).toBeGreaterThan(0);
    if (why !== undefined) expect(screen.getByText(why)).toBeTruthy();
    expect(await violations()).toEqual([]);
  });

  it("says when its settings couldn't load, and keeps the switch disabled", async () => {
    board();
    hub.webhookAnswer = problem(500, "internal", "x");
    await open();
    expect(
      await screen.findByText(
        "Couldn't load the webhook settings.",
        undefined,
        SLOW,
      ),
    ).toBeTruthy();
    expect(theSwitch().getAttribute("aria-disabled")).toBe("true");
  });
});

it("orders the side column before the log, for Tab and reading (spec §1)", async () => {
  board();
  await open();
  await screen.findByText(/published contract/);
  const week = screen.getByRole("heading", { name: "This week" });
  expect(
    week.compareDocumentPosition(log()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("titles the document for the hub", async () => {
  board();
  await open();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "Audit log",
  );
  expect(document.title).toBe("Audit log · hub.local · Koopla");
});
