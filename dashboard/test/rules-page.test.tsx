// The Rules page (Rules.dc.html, design/specs/dashboard-rules.md, ADR-0026):
// the list and its filters, the detail and its states, pause, resume and
// pin, edit mode and Save's answers, the preview's requests, a new rule,
// leaving with unsaved edits, and axe on each state.
import type { ActiveRule, App } from "@koopla/spec/types";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aCall,
  anApp,
  aRule,
  NOW,
  ruleSetOf,
  ruleTraffic,
  trafficOf,
} from "./data.js";
import { withViewport } from "./layout.js";
import { renderDashboard } from "./render.js";
import {
  aDraft,
  aManifest,
  aPreview,
  aRevision,
  aState,
  FakeRulesApi,
  pausedState,
  problem,
} from "./rules-api.js";

Element.prototype.scrollIntoView = vi.fn();
withViewport();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const at = (app: string, version: string): App => {
  const a = anApp(app);
  return { ...a, current: { ...a.current, version } };
};
const apps = [
  at("shop", "2.4.0"),
  at("invoicer", "3.1.0"),
  at("mailer", "1.0.0"),
  at("crm", "1.0.0"),
];

const withMap = (r: ActiveRule, map: Record<string, string>): ActiveRule => ({
  ...r,
  definition: { ...r.definition, map, retry: { attempts: 5 } },
});
const rules = ruleSetOf([
  withMap(
    aRule("invoice-on-order", "shop.order.paid", "invoicer.create_invoice"),
    {
      billTo: "$.customer.email",
      amount: "$.total",
      currency: '"EUR"',
    },
  ),
  aRule("notes-to-crm", "shop.customer.created", "crm.upsert_contact"),
  aRule("receipt-on-paid", "invoicer.invoice.paid", "mailer.send_receipt"),
  aRule("refund-on-cancel", "shop.order.cancelled", "invoicer.refund"),
]);
const traffic = trafficOf(
  [],
  [
    ruleTraffic("invoice-on-order", { callsPerMinute: 12, lastCall: aCall() }),
    ruleTraffic("receipt-on-paid", {
      callsPerMinute: 41,
      lastCall: aCall({ outcome: "output_invalid" }),
    }),
    ruleTraffic("notes-to-crm", {
      callsPerMinute: 0.2,
      lastCall: aCall({ outcome: "unreachable", retrying: true }),
    }),
  ],
);

async function open(path: string, api = new FakeRulesApi()) {
  const rendered = await renderDashboard({
    path,
    apps,
    traffic,
    tokens: [],
    rules,
    api: api.handle,
  });
  return { ...rendered, api };
}

const footer = () =>
  screen.getByText(/busiest first$|^\d+ of \d+ rules$/, { selector: "p" });
const optionIds = () =>
  screen
    .getAllByRole("option")
    .map((o) => o.querySelector(".font-mono")?.textContent);

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

describe("the list and the header", () => {
  it("lists every rule busiest first, with the header's numbers", async () => {
    const api = new FakeRulesApi();
    api.states = [pausedState("refund-on-cancel")];
    api.drafts = [
      aDraft(
        "late-fee",
        { rule: "late-fee", on: "shop.order.late", call: "invoicer.fee" },
        { base: null },
      ),
    ];
    await open("/rules", api);
    expect(document.title).toBe("Rules · hub.local · Koopla");
    await waitFor(() => {
      expect(
        screen.getByText(/rules? from git/).parentElement?.textContent,
      ).toBe("4 rules from gitmain@4f2a91c1 paused1 failing1 retrying1 draft");
    });
    expect(optionIds()).toEqual([
      "late-fee",
      "receipt-on-paid",
      "invoice-on-order",
      "notes-to-crm",
      "refund-on-cancel",
    ]);
    expect(footer().textContent).toBe("5 rules · busiest first");
    expect(
      screen.getByRole("option", { name: /^refund-on-cancel/ }).textContent,
    ).toContain("❚❚ paused");
    expect(
      screen.getByRole("button", {
        name: "Deploy from git 1 draft not in git yet",
      }),
    ).toBeTruthy();
  });

  it("filters by chip and search, and says how many show", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    api.states = [pausedState("refund-on-cancel")];
    const { router } = await open("/rules", api);
    await screen.findByText("❚❚ paused");
    await user.click(screen.getByRole("button", { name: "Failing" }));
    expect(router.state.location.search).toEqual({ filter: "failing" });
    expect(optionIds()).toEqual(["receipt-on-paid", "notes-to-crm"]);
    expect(footer().textContent).toBe("2 of 4 rules");
    expect(
      screen
        .getAllByRole("status")
        .some((s) => s.textContent === "2 of 4 rules"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Drafts" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Paused" }));
    await user.type(
      screen.getByRole("searchbox", { name: "Filter rules" }),
      "zzz",
    );
    expect(await screen.findByText("No rules match.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(router.state.location.search).toEqual({});
    expect(optionIds()).toHaveLength(4);
  });

  it("says when a filter has nothing", async () => {
    await open("/rules?filter=paused");
    expect(await screen.findByText("No paused rules.")).toBeTruthy();
  });

  it("scrolls a rule opened by link into view, without moving focus", async () => {
    // jsdom lays nothing out and has no Element.scrollTo: give the list a
    // height to scroll in, and record where the virtualiser scrolls to.
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 5_000,
    });
    const scrolled: number[] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: (options?: ScrollToOptions) => {
        scrolled.push(options?.top ?? 0);
      },
    });
    const many = Array.from({ length: 40 }, (_, i) =>
      aRule(
        `rule-${String(i).padStart(2, "0")}`,
        "shop.order.paid",
        "crm.sync",
      ),
    );
    await renderDashboard({
      path: "/rules?rule=rule-39",
      apps,
      traffic,
      tokens: [],
      rules: ruleSetOf(many),
      api: new FakeRulesApi().handle,
    });
    await screen.findByRole("heading", { level: 2, name: "rule-39" });
    await waitFor(() => {
      expect(Math.max(0, ...scrolled)).toBeGreaterThan(0);
    });
    expect(document.activeElement?.getAttribute("role")).not.toBe("option");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  });

  it("shows the empty hub", async () => {
    const api = new FakeRulesApi();
    await renderDashboard({
      path: "/rules",
      apps,
      traffic,
      tokens: [],
      rules: ruleSetOf([]),
      api: api.handle,
    });
    expect(
      await screen.findByRole("heading", { name: "No rules yet" }),
    ).toBeTruthy();
    expect(screen.getByText(/rules? from git/).parentElement?.textContent).toBe(
      "0 rules from gitmain@4f2a91c",
    );
  });

  it("lists the drafts in the Deploy from git panel", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    api.drafts = [aDraft("late-fee", { rule: "late-fee" }, { base: null })];
    await open("/rules", api);
    const button = await screen.findByRole("button", {
      name: "Deploy from git 1 draft not in git yet",
    });
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByRole("heading", { name: "Rules run from git" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /^late-fee/ }).getAttribute("href"),
    ).toBe("/rules?rule=late-fee&version=draft&tab=yaml");
    await user.keyboard("{Escape}");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });
});

describe("the detail", () => {
  it("shows a rule's mapping, run on a sample when no event came", async () => {
    await open("/rules?rule=invoice-on-order");
    expect(
      screen.getByRole("heading", { level: 2, name: "invoice-on-order" }),
    ).toBeTruthy();
    expect(await screen.findByText("Active · 12 runs/min")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Mapping" });
    await waitFor(() => {
      expect(within(table).getAllByRole("row")[1]?.textContent).toBe(
        'billTo←$.customer.email"ada@example.com"✓ string',
      );
    });
    expect(
      screen
        .getByRole("tab", { name: "Mapping" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("says when ?rule= names no rule", async () => {
    const user = userEvent.setup();
    const { router } = await open("/rules?rule=nope");
    expect(
      await screen.findByRole("heading", { name: "No rule called nope" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Show all rules" }));
    expect(router.state.location.search).toEqual({});
  });

  it("moves between tabs with the arrows", async () => {
    const user = userEvent.setup();
    const { router } = await open("/rules?rule=invoice-on-order");
    screen.getByRole("tab", { name: "Mapping" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(router.state.location.search).toEqual({
      rule: "invoice-on-order",
      tab: "yaml",
    });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "YAML" }),
    );
    expect(
      await screen.findByRole("region", {
        name: "invoice-on-order.yaml, YAML",
      }),
    ).toBeTruthy();
  });

  it("shows the deploy in the sub line", async () => {
    const api = new FakeRulesApi();
    api.revisions.set("invoice-on-order", [aRevision(4)]);
    await open("/rules?rule=invoice-on-order", api);
    expect(await screen.findByText("deployed 2 h ago")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy file path" })).toBeTruthy();
  });
});

describe("drafts (spec §4.2)", () => {
  it("says once when an apply lands the draft", async () => {
    const api = new FakeRulesApi();
    api.drafts = [
      aDraft("invoice-on-order", rules.rules[0]?.definition ?? {}, {
        digest: rules.rules[0]?.digest ?? "",
      }),
    ];
    const { queryClient, router } = await open(
      "/rules?rule=invoice-on-order&version=draft",
      api,
    );
    expect(
      await screen.findByRole("button", { name: "Discard draft" }),
    ).toBeTruthy();
    api.drafts = [];
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["rule-drafts"] }),
    );
    expect(
      await screen.findByText("Your draft is deployed", { selector: "b" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        rule: "invoice-on-order",
      });
    });
    expect(
      screen
        .getAllByRole("status")
        .some((s) => s.textContent === "Your draft is deployed"),
    ).toBe(true);
  });

  it("discards a draft after asking", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    api.drafts = [aDraft("invoice-on-order", { rule: "invoice-on-order" })];
    await open("/rules?rule=invoice-on-order", api);
    await user.click(
      await screen.findByRole("button", { name: "Discard draft" }),
    );
    expect(
      screen.getByText("Discard this draft? It can't be brought back."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" }),
    );
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => {
      expect(api.requests).toContain(
        "DELETE /api/v1/rule-drafts/invoice-on-order",
      );
    });
    expect(
      await screen.findByRole("button", { name: "Edit rule" }),
    ).toBeTruthy();
  });

  it("says a draft is out of date, and keeps it on the new base", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    api.drafts = [
      aDraft(
        "invoice-on-order",
        { rule: "invoice-on-order" },
        { stale: true, base: `sha256:${"7".repeat(64)}` },
      ),
    ];
    api.revisions.set("invoice-on-order", [
      aRevision(5, {
        appliedAt: new Date(NOW - 5 * 60_000).toISOString(),
        commit: "main@9c1e0aa",
      }),
    ]);
    await open("/rules?rule=invoice-on-order", api);
    expect(
      await screen.findByText(
        "invoice-on-order changed in git after you saved it: deployed 5 min ago from main@9c1e0aa.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep my version" }));
    await waitFor(() => {
      expect(api.saves[0]?.body.base).toBe(rules.rules[0]?.digest);
    });
  });
});

describe("pause, resume and pin (spec §10)", () => {
  const pausedApi = () => {
    const api = new FakeRulesApi();
    api.states = [pausedState("invoice-on-order")];
    api.manifests.set("invoicer", [
      aManifest("invoicer", "3.1.0", 1),
      aManifest("invoicer", "3.0.2", 5),
      aManifest("invoicer", "3.0.1", 16),
    ]);
    return api;
  };

  it("says why a contract paused it, and what waits", async () => {
    await open("/rules?rule=invoice-on-order", pausedApi());
    expect(await screen.findByText("Paused automatically")).toBeTruthy();
    expect(screen.getByText(/breaks this rule/).textContent).toMatch(
      /^invoicer v3\.1\.0 breaks this rule, so the hub paused it at \d\d:\d\d\. It last worked with v3\.0\.2\.$/,
    );
    expect(
      screen
        .getByRole("link", { name: "events are waiting" })
        .getAttribute("href"),
    ).toBe("/events?rule=invoice-on-order&status=paused");
    expect(screen.getByText("Paused by a contract")).toBeTruthy();
    // The held line ends the panel, after "How it ends", before the buttons.
    const panel = screen.getByText("Paused automatically").parentElement;
    const held = screen.getByText(/Each is dropped 72 hours/);
    expect(held.parentElement).toBe(panel);
    expect(
      screen.getByText(/It resumes on its own/).compareDocumentPosition(held) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      held.compareDocumentPosition(
        screen.getByRole("button", { name: "Pin to v3.0.2…" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("ends a manual pause's panel with the held line", async () => {
    const api = new FakeRulesApi();
    api.states = [
      aState("invoice-on-order", {
        state: "paused",
        held: 1,
        pauses: [
          { cause: "manual", at: new Date(NOW).toISOString(), by: null },
        ],
      }),
    ];
    await open("/rules?rule=invoice-on-order", api);
    const title = await screen.findByText("Paused by the operator");
    const panel = title.closest("p")?.parentElement;
    expect(
      screen.getByRole("link", { name: "event is waiting" }).closest("p")
        ?.parentElement,
    ).toBe(panel);
  });

  it("shows Test run's input in the map's order, not the hub's", async () => {
    const api = new FakeRulesApi();
    api.preview = () =>
      Response.json(
        aPreview({
          run: {
            input: { amount: 129, billTo: "ada@example.com", currency: "EUR" },
            missing: [],
            problems: [],
          },
        }),
      );
    await open("/rules?rule=invoice-on-order&tab=test", api);
    const box = await screen.findByRole("region", { name: "Input, JSON" });
    await waitFor(() => {
      expect(box.textContent).toContain("billTo");
    });
    const text = box.textContent;
    expect(text.indexOf("billTo")).toBeLessThan(text.indexOf("amount"));
    expect(text.indexOf("amount")).toBeLessThan(text.indexOf("currency"));
  });

  it("opens the pin picker on the good version and pins it", async () => {
    const user = userEvent.setup();
    const { api } = await open("/rules?rule=invoice-on-order", pausedApi());
    await user.click(
      await screen.findByRole("button", { name: "Pin to v3.0.2…" }),
    );
    const good = await screen.findByRole("radio", { name: /^v3\.0\.2/ });
    expect((good as HTMLInputElement).checked).toBe(true);
    expect(good.closest("label")?.textContent).toContain(
      "last worked with this rule",
    );
    expect(screen.queryByRole("radio", { name: /^v3\.1\.0/ })).toBeNull();
    expect(screen.getByText("Pin invoicer to")).toBeTruthy();
    // Cancel closes the picker and gives focus back to its button.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    const toggle = screen.getByRole("button", { name: "Pin to v3.0.2…" });
    expect(document.activeElement).toBe(toggle);
    await user.click(toggle);
    await user.click(
      await screen.findByRole("button", { name: "Pin to v3.0.2" }),
    );
    await waitFor(() => {
      expect(api.requests).toContain(
        "PUT /api/v1/rules/invoice-on-order/pins/invoicer",
      );
    });
    expect(await screen.findByText("Pinned to invoicer v3.0.2")).toBeTruthy();
    // Focus lands on Pause or Resume, which says whether the pin resumed it.
    await waitFor(() => {
      expect(document.activeElement?.textContent).toMatch(
        /(Pause|Resume) rule$/,
      );
    });
  });

  it("puts rule_incompatible's problems on the Mapping rows", async () => {
    const user = userEvent.setup();
    const api = pausedApi();
    api.resumeAnswers = [
      problem(422, "rule_incompatible", {
        rule: "invoice-on-order",
        app: "invoicer",
        version: "3.1.0",
        problems: [
          {
            code: "field_not_found",
            at: "/map/billTo",
            message: "invoicer v3.1.0 has no input field billTo",
          },
        ],
      }),
    ];
    await open("/rules?rule=invoice-on-order", api);
    await screen.findByText("Paused automatically");
    const resumes = screen.getAllByRole("button", { name: "Resume rule" });
    await user.click(resumes.at(-1) ?? document.body);
    const message = await screen.findByText(
      /It still breaks against invoicer v3\.1\.0\./,
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(message);
    });
    const row = screen
      .getByRole("table", { name: "Mapping" })
      .querySelectorAll('[role="row"]')[1];
    expect(row?.textContent).toContain(
      "invoicer v3.1.0 has no input field billTo",
    );
  });
});

describe("editing (spec §6)", () => {
  it("edits in place, and offers to keep the edit on draft_stale", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    const newer = `sha256:${"9".repeat(64)}`;
    api.saveAnswers = [
      problem(409, "draft_stale", { rule: "invoice-on-order", digest: newer }),
    ];
    const { router } = await open("/rules?rule=invoice-on-order", api);
    await user.click(screen.getByRole("button", { name: "Edit rule" }));
    const expr = screen.getByRole("textbox", { name: "Expression for billTo" });
    await waitFor(() => {
      expect(document.activeElement).toBe(expr);
    });
    await user.clear(expr);
    await user.type(expr, "$lowercase($.customer.email)");
    expect(screen.getByText("Not saved")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(
      await screen.findByText("invoice-on-order changed in git"),
    ).toBeTruthy();
    const keep = screen.getByRole("button", { name: "Keep my version" });
    await waitFor(() => {
      expect(document.activeElement).toBe(keep);
    });
    expect(api.saves[0]?.body.base).toBe(rules.rules[0]?.digest);
    await user.click(keep);
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        rule: "invoice-on-order",
        version: "draft",
      });
    });
    expect(api.saves[1]?.body.base).toBe(newer);
    expect(api.saves[1]?.body.rule["map"]).toEqual({
      billTo: "$lowercase($.customer.email)",
      amount: "$.total",
      currency: '"EUR"',
    });
    expect(
      await screen.findByText(/It runs nothing until it's in git\.$/),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Draft" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("runs the preview on the edit, and aborts the one it replaces", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    let n = 0;
    api.preview = () => (n++ === 0 ? "never" : Response.json(aPreview()));
    await open("/rules?rule=invoice-on-order", api);
    await waitFor(() => {
      expect(api.previews).toHaveLength(1);
    });
    await user.click(screen.getByRole("button", { name: "Edit rule" }));
    const expr = screen.getByRole("textbox", { name: "Expression for amount" });
    await user.type(expr, " * 2");
    await waitFor(() => {
      expect(api.previews.length).toBeGreaterThan(1);
    });
    const last = api.previews.at(-1);
    expect(
      (last?.body["rule"] as { map: Record<string, string> }).map["amount"],
    ).toBe("$.total * 2");
    expect(api.previews[0]?.signal?.aborted).toBe(true);
    // One request after typing stops, not one per key.
    expect(api.previews).toHaveLength(2);
  });

  it("asks before leaving an edit with changes", async () => {
    const user = userEvent.setup();
    const { router } = await open("/rules?rule=invoice-on-order");
    await user.click(screen.getByRole("button", { name: "Edit rule" }));
    await user.type(
      screen.getByRole("textbox", { name: "Expression for amount" }),
      "1",
    );
    await user.click(screen.getByRole("option", { name: /^receipt-on-paid/ }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Discard your changes to invoice-on-order?",
    });
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Keep editing" }),
    );
    expect(await violations()).toEqual([]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(router.state.location.search).toEqual({ rule: "invoice-on-order" });
    await user.click(screen.getByRole("option", { name: /^receipt-on-paid/ }));
    await user.click(
      await screen.findByRole("button", { name: "Discard changes" }),
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ rule: "receipt-on-paid" });
    });
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  it("starts a new rule, and Cancel removes it", async () => {
    const user = userEvent.setup();
    const { router } = await open("/rules");
    await user.click(screen.getByRole("button", { name: "+ New rule" }));
    expect(router.state.location.search).toEqual({ new: 1 });
    const id = await screen.findByRole("textbox", { name: "Rule id" });
    await waitFor(() => {
      expect(document.activeElement).toBe(id);
    });
    expect(
      screen.getByRole("heading", { level: 2, name: "New rule" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Pick an event and an action to map their fields."),
    ).toBeTruthy();
    expect(screen.getByRole("option", { name: /^new rule/ })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "File" })).toHaveProperty(
      "value",
      "rules/new-rule.yaml",
    );
    await user.type(id, "invoice-on-order");
    expect(
      screen.getByText(/invoice-on-order already exists\. Edit it instead/),
    ).toBeTruthy();
    expect(await violations()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(
      await screen.findByRole("button", { name: "Discard changes" }),
    );
    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
    expect(screen.queryByRole("option", { name: /^new rule/ })).toBeNull();
  });
});

describe("export steps (cli-rules-pull.md §11)", () => {
  const steps = () =>
    screen.getAllByRole("listitem").map((item) => item.textContent);

  it("offers rules pull first, each command with its own copy", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    const api = new FakeRulesApi();
    api.drafts = [
      aDraft("invoice-on-order", {
        ...rules.rules[0]?.definition,
        map: { billTo: "$.customer.email" },
      }),
    ];
    await open("/rules?rule=invoice-on-order&version=draft&tab=yaml", api);
    await screen.findByRole("button", { name: "Copy pull command" });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    expect(steps().slice(0, 3)).toEqual([
      "1Run npx koopla rules pull in your repository. It writes every draft into its file and keeps the file's comments.",
      "2Or copy or download this draft, and replace rules/invoice-on-order.yaml in your repository with it.",
      "3Commit, then run npx koopla rules apply. The apply deploys it and clears this draft.",
    ]);
    expect(
      screen.getByText(/^Copying or downloading replaces the file/).textContent,
    ).toBe(
      "Copying or downloading replaces the file, so its comments are lost. rules pull keeps them.",
    );
    await user.click(screen.getByRole("button", { name: "Copy pull command" }));
    expect(writeText).toHaveBeenLastCalledWith("npx koopla rules pull");
    await user.click(screen.getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenLastCalledWith("npx koopla rules apply");
    expect(await violations()).toEqual([]);
  });

  it("names the folder of a new rule outside rules/", async () => {
    const api = new FakeRulesApi();
    api.drafts = [
      aDraft(
        "late-fee",
        { rule: "late-fee", on: "shop.order.late", call: "invoicer.fee" },
        { base: null, source: "config/rules/late-fee.yaml" },
      ),
    ];
    await open("/rules?rule=late-fee&version=draft&tab=yaml", api);
    await screen.findByRole("button", { name: "Copy pull command" });
    expect(steps().slice(0, 2)).toEqual([
      "1Run npx koopla rules pull config/rules in your repository. It writes every draft into its file and keeps the file's comments.",
      "2Or copy or download this draft, and save it as config/rules/late-fee.yaml in your repository.",
    ]);
    expect(screen.queryByText(/^Copying or downloading/)).toBeNull();
  });
});

describe("axe (spec §14)", () => {
  it.each([
    ["the list with nothing selected", "/rules"],
    ["a rule's Mapping", "/rules?rule=invoice-on-order"],
    ["a rule's YAML", "/rules?rule=invoice-on-order&tab=yaml"],
    ["a rule's Test run", "/rules?rule=invoice-on-order&tab=test"],
    ["a rule's History", "/rules?rule=invoice-on-order&tab=history"],
    ["an unknown rule", "/rules?rule=nope"],
  ])("has no violations on %s", async (_, path) => {
    const api = new FakeRulesApi();
    api.revisions.set("invoice-on-order", [aRevision(4)]);
    api.drafts = [aDraft("late-fee", { rule: "late-fee" }, { base: null })];
    await open(path, api);
    await waitFor(() => {
      expect(screen.queryAllByRole("option").length).toBeGreaterThan(0);
    });
    expect(await violations()).toEqual([]);
  });

  it("has no violations with the pause panel and the pin picker open", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    api.states = [pausedState("invoice-on-order")];
    api.manifests.set("invoicer", [aManifest("invoicer", "3.0.2", 5)]);
    await open("/rules?rule=invoice-on-order", api);
    await user.click(
      await screen.findByRole("button", { name: "Pin to v3.0.2…" }),
    );
    await screen.findByRole("radio", { name: /^v3\.0\.2/ });
    expect(await violations()).toEqual([]);
  });

  it("has no violations with a draft and in edit mode", async () => {
    const user = userEvent.setup();
    const api = new FakeRulesApi();
    api.drafts = [
      aDraft("invoice-on-order", {
        ...rules.rules[0]?.definition,
        map: { billTo: "$.customer.email" },
      }),
    ];
    await open("/rules?rule=invoice-on-order&version=draft", api);
    expect(await screen.findByText(/^Removed: amount, currency$/)).toBeTruthy();
    expect(await violations()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Edit draft" }));
    await screen.findByRole("button", { name: "Save draft" });
    expect(await violations()).toEqual([]);
  });
});
