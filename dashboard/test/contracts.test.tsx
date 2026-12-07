// The Contracts page (design/specs/dashboard-contracts.md, ADR-0023): its
// states, the board's Budget, breaking only, pinning and undo, one 422
// among three, and the nav badge.
import type { App, ManifestDetail, Problem } from "@koopla/spec/types";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appHealth } from "../src/features/apps/health.js";
import {
  budgetComparison,
  budgetManifest,
  pausedAt,
  running,
} from "./contracts-data.js";
import { anApp, aRule, iso, MIN, NOW, ruleSetOf } from "./data.js";
import { FakeContractsApi } from "./hub-api.js";
import { withViewport } from "./layout.js";
import { renderDashboard } from "./render.js";

Element.prototype.scrollIntoView = vi.fn();
withViewport();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const VERSIONS = ["3.1.0", "3.0.2", "3.0.0", "2.9.0"];

function budgetApp(paused = ["expenses-to-budget", "invoice-to-budget"]): App {
  return anApp("budget", {
    current: {
      app: "budget",
      version: "3.1.0",
      digest: `sha256:9f2c${"0".repeat(56)}41ab`,
      publishedAt: iso(NOW - 18 * MIN),
      actions: 2,
      events: 1,
    },
    contract: { version: "3.1.0", against: "3.0.2", breaking: 4, paused },
  });
}

function passing(id: string, ago: number): App {
  return anApp(id, {
    current: {
      app: id,
      version: "1.2.0",
      digest: `sha256:${"1".repeat(64)}`,
      publishedAt: iso(NOW - ago),
      actions: 1,
      events: 0,
    },
    contract: { version: "1.2.0", against: "1.1.0", breaking: 0, paused: [] },
  });
}

const RULES = [
  aRule("expenses-to-budget", "expenses.expense.added", "budget.add_row"),
  aRule("invoice-to-budget", "invoicer.invoice.paid", "budget.add_row"),
];

/** The board's hub: Budget paused two rules; the others pass. */
function boardApi(rules = RULES): FakeContractsApi {
  const api = new FakeContractsApi();
  api.manifests.set(
    "budget",
    VERSIONS.map((v, i): ManifestDetail => ({
      app: "budget",
      version: v,
      digest:
        i === 0
          ? `sha256:9f2c${"0".repeat(56)}41ab`
          : `sha256:${String(i).repeat(64)}`,
      publishedAt: iso(NOW - (18 + i * 60 * 24) * MIN),
      actions: 2,
      events: 1,
      manifest: budgetManifest(v),
    })),
  );
  api.compare = (app, from) =>
    app === "budget" ? budgetComparison(from) : undefined;
  api.ruleSet = ruleSetOf(rules);
  api.states = rules.map((r) => pausedAt(r.rule, "budget", "3.0.2", 12));
  return api;
}

async function renderBoard(api = boardApi(), path = "/contracts/budget") {
  const user = userEvent.setup();
  const view = await renderDashboard({
    path,
    apps: [
      budgetApp(),
      passing("invoicer", 2 * 60 * MIN),
      passing("shop", MIN),
    ],
    api: api.handle,
  });
  return { ...view, user, api };
}

const problem422 = (problem: Partial<Problem>) =>
  new Response(
    JSON.stringify({
      type: "https://koopla.dev/docs/errors/rule_incompatible",
      title: "The rule doesn't fit that version.",
      status: 422,
      code: "rule_incompatible",
      ...problem,
    }),
    { status: 422, headers: { "Content-Type": "application/problem+json" } },
  );

describe("the Contracts page", () => {
  it("lists apps problems first and shows Budget's contract", async () => {
    await renderBoard();
    const list = screen.getByRole("listbox", { name: /apps/i });
    const options = within(list).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining("budget"),
      expect.stringContaining("shop"),
      expect.stringContaining("invoicer"),
    ]);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    expect(
      await screen.findByRole("heading", { level: 2, name: "budget" }),
    ).toBeTruthy();
    expect(screen.getAllByText(/4 breaking changes/).length).toBeGreaterThan(0);
    // The tabs: the broken groups first.
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^add_row, 3 breaking and 1 safe change, action$/,
        ),
      ]),
    );
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    // The diff draws add_row's input.
    expect(
      await screen.findByRole("table", {
        name: "add_row input, v3.0.2 compared with v3.1.0",
      }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("heading", { name: "Rules affected (2)" }),
    ).toBeTruthy();
    expect(screen.getAllByText("paused automatically · 12 held")).toHaveLength(
      2,
    );
  });

  it("separates rule ids and fields with commas, outside the links", async () => {
    await renderBoard();
    const finding = await screen.findByRole("listitem", {
      name: /^input\.amount, number → string, breaking/,
    });
    expect(finding.textContent).toContain(
      "used by expenses-to-budget, invoice-to-budget",
    );
    const link = within(finding).getByRole("link", {
      name: "expenses-to-budget",
    });
    expect(link.textContent).toBe("expenses-to-budget");
    const rules = screen.getByRole("list", { name: /^Rules affected/ });
    const row = within(rules)
      .getAllByRole("listitem")
      .find((li) => li.textContent.includes("invoice-to-budget"));
    expect(row?.textContent).toContain("uses amount, currency");
  });

  it("asks the hub to compare the versions the URL names", async () => {
    const { api } = await renderBoard(
      boardApi(),
      "/contracts/budget?from=3.0.0",
    );
    await waitFor(() => {
      expect(api.requests).toContain(
        "GET /api/v1/apps/budget/compare?from=3.0.0&to=3.1.0",
      );
    });
  });

  it("shows only breaking changes, and says so", async () => {
    const { user } = await renderBoard();
    const toggle = await screen.findByRole("button", { name: "Breaking only" });
    await user.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("note")).toBeNull();
    expect(
      screen.getByText(/Showing 4 breaking changes in 2 actions\./),
    ).toBeTruthy();
  });

  it("pins both rules to v3.0.2, then undoes it", async () => {
    const { user, api } = await renderBoard();
    const pin = await screen.findByRole("button", {
      name: "Pin rules to v3.0.2",
    });
    await user.click(pin);
    expect(document.activeElement).toBe(
      await screen.findByRole("button", { name: "✓ Pinned to v3.0.2 · undo" }),
    );
    expect(api.requests).toEqual(
      expect.arrayContaining([
        "PUT /api/v1/rules/expenses-to-budget/pins/budget",
        "PUT /api/v1/rules/invoice-to-budget/pins/budget",
      ]),
    );
    expect(
      await screen.findAllByText("pinned to v3.0.2 · running"),
    ).toHaveLength(2);
    expect(
      screen.getByText("2 rules pinned to v3.0.2 and running."),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "✓ Pinned to v3.0.2 · undo" }),
    );
    expect(
      await screen.findByRole("button", { name: "Pin rules to v3.0.2" }),
    ).toBeTruthy();
    expect(api.requests).toEqual(
      expect.arrayContaining([
        "DELETE /api/v1/rules/expenses-to-budget/pins/budget",
        "DELETE /api/v1/rules/invoice-to-budget/pins/budget",
      ]),
    );
    expect(
      await screen.findAllByText("paused automatically · 12 held"),
    ).toHaveLength(2);
  });

  it("pins 2 of 3 when one rule doesn't fit v3.0.2", async () => {
    const rules = [
      ...RULES,
      aRule("budget-alerts", "budget.row.added", "notes.add_note"),
    ];
    const api = boardApi(rules);
    api.pinAnswers.set(
      "invoice-to-budget",
      problem422({
        problems: [
          {
            code: "type_mismatch",
            at: "/map/currency",
            message: "currency is gone",
          },
        ],
      }),
    );
    const { user } = await renderBoard(api);
    await user.click(
      await screen.findByRole("button", { name: "Pin rules to v3.0.2" }),
    );
    expect(
      await screen.findByRole("button", {
        name: "✓ Pinned 2 of 3 rules to v3.0.2 · undo",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("Couldn't pin: v3.0.2 doesn't fit this rule either."),
    ).toBeTruthy();
    expect(screen.getByText(/currency is gone/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open the rule →" })
        .getAttribute("href"),
    ).toBe("/rules/invoice-to-budget");
    expect(
      screen.getByText(
        "2 of 3 rules pinned to v3.0.2. invoice-to-budget couldn't be pinned.",
      ),
    ).toBeTruthy();
    // No Retry for a rule that doesn't fit.
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("unpins a pinned rule, which pauses again", async () => {
    const api = boardApi();
    // Pinned before the page opened: the fake keeps the pause it lifted.
    await api.handle("/api/v1/rules/expenses-to-budget/pins/budget", {
      method: "PUT",
      body: JSON.stringify({ version: "3.0.2" }),
    });
    const { user } = await renderBoard(api);
    expect(await screen.findByText("pinned to v3.0.2 · running")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Unpin" }));
    expect(
      await screen.findByText(
        "expenses-to-budget is paused again: v3.1.0 still breaks it.",
      ),
    ).toBeTruthy();
    expect(api.requests).toContain(
      "DELETE /api/v1/rules/expenses-to-budget/pins/budget",
    );
  });

  it("moves focus to the rules heading when pins made elsewhere end the button", async () => {
    const api = boardApi();
    const { queryClient } = await renderBoard(api);
    const pin = await screen.findByRole("button", {
      name: "Pin rules to v3.0.2",
    });
    pin.focus();
    // Someone else pins both: the stream invalidates rules.
    for (const rule of ["expenses-to-budget", "invoice-to-budget"])
      await api.handle(`/api/v1/rules/${rule}/pins/budget`, {
        method: "PUT",
        body: JSON.stringify({ version: "3.0.2" }),
      });
    await queryClient.invalidateQueries({ queryKey: ["rules"] });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Pin/ })).toBeNull();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Rules affected (2)" }),
    );
  });

  it("says a rule that uses nothing broken is compatible", async () => {
    const api = boardApi([
      aRule("budget-alerts", "budget.row.added", "notes.add_note"),
    ]);
    api.states = [running("budget-alerts")];
    await renderBoard(api);
    expect(
      await screen.findByRole("heading", {
        name: "Rules using this contract (1)",
      }),
    ).toBeTruthy();
    expect(screen.getByText("compatible")).toBeTruthy();
  });

  it("shows the first version of an app with nothing to compare", async () => {
    const api = new FakeContractsApi();
    api.manifests.set("notes", [
      {
        app: "notes",
        version: "1.0.0",
        digest: `sha256:${"2".repeat(64)}`,
        publishedAt: iso(NOW - MIN),
        actions: 1,
        events: 0,
        manifest: {
          koopla: "0.1",
          app: "notes",
          version: "1.0.0",
          actions: {
            add_note: {
              input: {
                type: "object",
                properties: { text: { type: "string" } },
              },
            },
          },
        },
      },
    ]);
    await renderDashboard({
      path: "/contracts/notes",
      apps: [anApp("notes")],
      api: api.handle,
    });
    expect(
      await screen.findByText(
        "Versions · this is the first one, so there is nothing to compare yet",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Breaking only" })).toBeNull();
    expect(
      await screen.findByText(
        "No rules use notes yet. A rule that calls its actions or listens to its events shows here.",
      ),
    ).toBeTruthy();
  });

  it("names an app it doesn't know, and links to the first", async () => {
    await renderBoard(boardApi(), "/contracts/budgte");
    expect(screen.getByText("No app called budgte")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Show budget →" }).getAttribute("href"),
    ).toBe("/contracts/budget");
  });

  it("says when the hub has no apps", async () => {
    await renderDashboard({ path: "/contracts", apps: [] });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
      "Contracts",
    );
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("says when the apps couldn't load", async () => {
    await renderDashboard({ path: "/contracts", apps: new Error("down") });
    expect(
      await screen.findByRole(
        "heading",
        { name: "Couldn't load contracts." },
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("opens the manifest and returns focus when it closes", async () => {
    const { user } = await renderBoard();
    const open = await screen.findByRole("button", { name: "Open manifest →" });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "budget v3.1.0" });
    expect(await within(dialog).findByText("sha256:9f2c…41ab")).toBeTruthy();
    expect(await within(dialog).findByText(/"add_row"/)).toBeTruthy();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Close" }),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it("shows the diff's mark of a changed line for screen readers", async () => {
    await renderBoard();
    const table = await screen.findByRole("table", {
      name: "add_row input, v3.0.2 compared with v3.1.0",
    });
    expect(
      within(table).getAllByText(/removed, breaking:/).length,
    ).toBeGreaterThan(0);
    expect(within(table).getAllByText(/added, safe:/).length).toBeGreaterThan(
      0,
    );
  });
});

describe("the Contracts nav badge", () => {
  it("counts the apps pausing rules, as Needs attention does", async () => {
    const apps = [
      budgetApp(),
      passing("invoicer", MIN),
      anApp("shop", {
        contract: {
          version: "2.0.0",
          against: "1.9.0",
          breaking: 1,
          paused: [],
        },
      }),
    ];
    await renderDashboard({ path: "/", apps });
    expect(
      screen.getByRole("link", { name: "Contracts, 1 app pausing rules" }),
    ).toBeTruthy();
    expect(
      apps.filter((a) => appHealth(a, undefined, NOW).state === "contract"),
    ).toHaveLength(1);
  });

  it("hides at 0", async () => {
    await renderDashboard({ path: "/", apps: [passing("invoicer", MIN)] });
    expect(screen.getByRole("link", { name: "Contracts" })).toBeTruthy();
  });
});

// axe-core in both themes (ADR-0008 §10). jsdom computes no styles, so
// contrast is design/test/themes.test.ts's, and the e2e script's.
async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

describe.each(["light", "dark"])("Contracts in the %s theme", (theme) => {
  afterEach(() => {
    delete document.documentElement.dataset["theme"];
  });

  it("has no violations on the board's Budget", async () => {
    document.documentElement.dataset["theme"] = theme;
    await renderBoard();
    await screen.findByRole("table", {
      name: "add_row input, v3.0.2 compared with v3.1.0",
    });
    await screen.findByRole("button", { name: "Pin rules to v3.0.2" });
    expect(await violations()).toEqual([]);
  });

  it("has no violations with a pin that failed and breaking only", async () => {
    document.documentElement.dataset["theme"] = theme;
    const api = boardApi();
    api.pinAnswers.set("invoice-to-budget", problem422({}));
    const { user } = await renderBoard(api);
    await user.click(
      await screen.findByRole("button", { name: "Pin rules to v3.0.2" }),
    );
    await screen.findByRole("link", { name: "Open the rule →" });
    await user.click(screen.getByRole("button", { name: "Breaking only" }));
    expect(await violations()).toEqual([]);
  });

  it("has no violations with the manifest open", async () => {
    document.documentElement.dataset["theme"] = theme;
    const { user } = await renderBoard();
    await user.click(
      await screen.findByRole("button", { name: "Open manifest →" }),
    );
    await screen.findByText(/"add_row"/);
    expect(await violations()).toEqual([]);
  });

  it("has no violations at 760 px, with the unified diff", async () => {
    document.documentElement.dataset["theme"] = theme;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    await renderBoard();
    await screen.findByRole("table", {
      name: "add_row input, v3.0.2 compared with v3.1.0",
    });
    expect(await violations()).toEqual([]);
  });

  it("has no violations when the apps couldn't load", async () => {
    document.documentElement.dataset["theme"] = theme;
    await renderDashboard({ path: "/contracts", apps: new Error("down") });
    await screen.findByRole(
      "heading",
      { name: "Couldn't load contracts." },
      { timeout: 3000 },
    );
    expect(await violations()).toEqual([]);
  });
});
