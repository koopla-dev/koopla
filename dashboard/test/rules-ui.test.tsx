// Rules on Overview and Apps (BORG-446, spec §2a and §3): the Active rules
// card, the app panel's Rules row, the Rules panel, Focus's connections and
// the Rule lanes view.
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aCall,
  anApp,
  aRule,
  iso,
  MIN,
  NOW,
  ruleSetOf,
  ruleTraffic,
  someTraffic,
  trafficOf,
} from "./data.js";
import { renderDashboard } from "./render.js";
import { pausedState } from "./rules-api.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const apps = [
  anApp("shop"),
  anApp("invoicer"),
  anApp("mailer"),
  anApp("crm", {
    presence: { status: "offline", lastSeenAt: iso(NOW - 12 * MIN) },
  }),
];
const ruleList = [
  aRule("invoice-on-order", "shop.order.paid", "invoicer.create_invoice"),
  aRule("invoice-to-crm", "invoicer.invoice.created", "crm.log_activity"),
  aRule("notes-to-crm", "shop.customer.created", "crm.upsert_contact"),
  aRule("receipt-on-paid", "invoicer.invoice.paid", "mailer.send_receipt"),
  aRule("refund-on-cancel", "shop.order.cancelled", "invoicer.refund"),
  aRule("welcome-mail", "shop.customer.created", "mailer.send_welcome"),
];
const rules = ruleSetOf(ruleList);
const traffic = trafficOf(
  [
    someTraffic("shop", { callsPerMinute: 30 }),
    someTraffic("invoicer", { callsPerMinute: 20 }),
    someTraffic("mailer", { callsPerMinute: 5 }),
    someTraffic("crm", { callsPerMinute: 0 }),
  ],
  [
    ruleTraffic("invoice-on-order", {
      callsPerMinute: 12.4,
      lastCall: aCall(),
    }),
    ruleTraffic("receipt-on-paid", {
      callsPerMinute: 41,
      lastCall: aCall({ outcome: "output_invalid", durationMs: 80 }),
    }),
    ruleTraffic("notes-to-crm", {
      callsPerMinute: 0.2,
      lastCall: aCall({ outcome: "unreachable", retrying: true }),
    }),
    ruleTraffic("welcome-mail", { callsPerMinute: 3 }),
  ],
);

describe("Overview", () => {
  it("counts the active rules", async () => {
    await renderDashboard({ apps, traffic, tokens: [], rules });
    const card = screen.getByText("Active rules").parentElement;
    expect(card?.textContent).toBe("Active rules6of 6 · all versioned in git");
  });

  it("shows a dash in the card while the rules load", async () => {
    await renderDashboard({ apps, traffic, tokens: [] });
    const card = screen.getByText("Active rules").parentElement;
    expect(card?.textContent).toContain("–");
  });

  it("lists the selected app's rules, 3 and then +N more", async () => {
    const user = userEvent.setup();
    await renderDashboard({
      path: "/?app=shop",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    const panel = screen.getByRole("region", { name: "shop" });
    const facts = within(panel).getByText("Rules").nextElementSibling;
    expect(facts?.textContent).toBe(
      "invoice-on-ordernotes-to-crmrefund-on-cancel+1 more",
    );
    const more = within(panel).getByRole("button", { name: "+1 more" });
    expect(more.getAttribute("title")).toBe(
      "invoice-on-order, notes-to-crm, refund-on-cancel, welcome-mail",
    );
    await user.click(more);
    expect(facts?.textContent).toContain("welcome-mail");
  });

  it("says None yet for an app no rule uses", async () => {
    await renderDashboard({
      path: "/?app=crm",
      apps: [...apps, anApp("lonely")],
      traffic,
      tokens: [],
      rules: ruleSetOf([]),
    });
    const panel = screen.getByRole("region", { name: "crm" });
    expect(
      within(panel).getByText("Rules").nextElementSibling?.textContent,
    ).toBe("None yet");
  });

  it("shows the Rules panel: failing, then paused, then retrying, then busiest, at most 5", async () => {
    await renderDashboard({ apps, traffic, tokens: [], rules });
    const panel = screen.getByRole("region", { name: "Rules" });
    expect(
      within(panel)
        .getByRole("link", { name: "View all 6" })
        .getAttribute("href"),
    ).toBe("/rules");
    const rows = within(panel).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "receipt-on-paidfailinginvoicer.invoice.paid → mailer.send_receipt41/min",
      "notes-to-crmretryingshop.customer.created → crm.upsert_contact<1/min",
      "invoice-on-ordershop.order.paid → invoicer.create_invoice12/min",
      "welcome-mailshop.customer.created → mailer.send_welcome3/min",
      "invoice-to-crminvoicer.invoice.created → crm.log_activity0/min",
    ]);
  });

  it("reads a paused rule as paused, and links each row to the Rules page", async () => {
    await renderDashboard({
      apps,
      traffic,
      tokens: [],
      rules,
      ruleStates: { rules: [pausedState("refund-on-cancel")] },
    });
    const panel = screen.getByRole("region", { name: "Rules" });
    const rows = within(panel).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent).slice(0, 3)).toEqual([
      "receipt-on-paidfailinginvoicer.invoice.paid → mailer.send_receipt41/min",
      "refund-on-cancelpausedshop.order.cancelled → invoicer.refundpaused",
      "notes-to-crmretryingshop.customer.created → crm.upsert_contact<1/min",
    ]);
    expect(
      within(rows[1] ?? document.body)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe("/rules?rule=refund-on-cancel");
  });

  it("says how to add a rule when there are none", async () => {
    await renderDashboard({ apps, traffic, tokens: [], rules: ruleSetOf([]) });
    const panel = screen.getByRole("region", { name: "Rules" });
    expect(panel.textContent).toContain(
      "No rules yet. Rules live in git: add one, then run koopla rules apply.",
    );
    expect(within(panel).queryByRole("link", { name: /View all/ })).toBeNull();
    expect(
      within(panel)
        .getByRole("link", { name: "+ New rule" })
        .getAttribute("href"),
    ).toBe("/rules?new=1");
  });
});

describe("Apps, Focus", () => {
  it("draws the apps that send to it and the apps it calls", async () => {
    await renderDashboard({
      path: "/apps/invoicer",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    expect(screen.getByText(/^Showing 1 app and its/).textContent).toBe(
      "Showing 1 app and its 3 direct connections.",
    );
    const graph = screen.getByRole("group", {
      name: "Connections of invoicer",
    });
    // Each name starts with the text the node shows (WCAG 2.5.3).
    const names = [
      "shop, sends to invoicer, online",
      "crm, called by invoicer, offline",
      "mailer, called by invoicer, online",
    ];
    expect(within(graph).getAllByRole("button")).toEqual(
      names.map((name) => within(graph).getByRole("button", { name })),
    );
  });

  it("lists every connection in the table, with its rule and last call", async () => {
    await renderDashboard({
      path: "/apps/invoicer",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    const table = screen.getByRole("table", {
      name: "Connections of invoicer",
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["DIR", "APP", "RULE", "PER MIN", "LAST CALL"]);
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((r) => r.textContent),
    ).toEqual([
      "→ in sends to invoicershopinvoice-on-order12✓ 59 ms",
      "→ in sends to invoicershoprefund-on-cancel0– no calls yet",
      "out → called by invoicercrminvoice-to-crm0– no calls yet",
      "out → called by invoicermailerreceipt-on-paid41✕ schema",
    ]);
  });

  it("goes to an app from its node", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({
      path: "/apps/invoicer",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    await user.click(
      screen.getByRole("button", { name: "shop, sends to invoicer, online" }),
    );
    expect(router.state.location.pathname).toBe("/apps/shop");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Focus: shop" }),
    );
  });

  it("shows 3 nodes and +N more past 4, and every connection in the table", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 10 }, (_, i) => `app-${String(i)}`);
    await renderDashboard({
      path: "/apps/shop",
      apps: [anApp("shop"), ...many.map((id) => anApp(id))],
      traffic: trafficOf([]),
      tokens: [],
      rules: ruleSetOf(
        many.map((id) => aRule(`to-${id}`, "shop.order.paid", `${id}.run`)),
      ),
    });
    expect(screen.getByText(/^Showing 1 app and its/).textContent).toBe(
      "Showing 1 app and its 10 direct connections.",
    );
    const graph = screen.getByRole("group", { name: "Connections of shop" });
    const nodes = within(graph).getAllByRole("button");
    expect(nodes).toHaveLength(4);
    const more = within(graph).getByRole("button", {
      name: "+7 more apps shop calls. Show them in the table",
    });
    const table = screen.getByRole("table", { name: "Connections of shop" });
    expect(within(table).getAllByRole("row")).toHaveLength(11);
    await user.click(more);
    expect(document.activeElement).toBe(table);
  });

  it("says how many apps it hides", async () => {
    await renderDashboard({
      path: "/apps/mailer",
      apps: [...apps, anApp("cal")],
      traffic,
      tokens: [],
      rules,
    });
    expect(screen.getByText(/^Showing 1 app and its/).textContent).toBe(
      "Showing 1 app and its 2 direct connections. The other 2 apps are hidden.",
    );
  });

  it("keeps the sentence for an app no rule connects", async () => {
    await renderDashboard({
      path: "/apps/crm",
      apps,
      traffic,
      tokens: [],
      rules: ruleSetOf([]),
    });
    expect(
      screen.getByText(/^No rule connects crm to another app yet/),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("Apps, Rule lanes", () => {
  it("sits between Focus and Table, and the arrows reach it", async () => {
    const user = userEvent.setup();
    const { router } = await renderDashboard({
      path: "/apps",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Focus",
      "Rule lanes",
      "Table",
    ]);
    screen.getByRole("tab", { name: "Focus" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(router.state.location.search).toEqual({ view: "lanes" });
    expect(screen.getByRole("tabpanel", { name: "Rule lanes" })).toBeTruthy();
  });

  it("lists every rule, busiest first, as event, rule and action", async () => {
    await renderDashboard({
      path: "/apps?view=lanes",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    expect(screen.getByText(/^Busiest first/).textContent).toBe(
      "Busiest first. 6 rules. Reads left to right: event, rule, action.",
    );
    const table = screen.getByRole("table", { name: "Rule lanes" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["EVENT", "RULE", "ACTION", "RUNS / MIN"]);
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((r) => r.textContent),
    ).toEqual([
      "invoicer.invoice.paidreceipt-on-paid, failingmailer.send_receipt41",
      "shop.order.paidinvoice-on-orderinvoicer.create_invoice12",
      "shop.customer.createdwelcome-mailmailer.send_welcome3",
      "shop.customer.creatednotes-to-crmcrm.upsert_contact, crm offline<1",
      "invoicer.invoice.createdinvoice-to-crmcrm.log_activity, crm offline0",
      "shop.order.cancelledrefund-on-cancelinvoicer.refund0",
    ]);
  });

  it("draws a paused lane as paused, and links each rule to the Rules page", async () => {
    await renderDashboard({
      path: "/apps?view=lanes",
      apps,
      traffic,
      tokens: [],
      rules,
      ruleStates: { rules: [pausedState("refund-on-cancel")] },
    });
    const table = screen.getByRole("table", { name: "Rule lanes" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.at(-1)?.textContent).toBe(
      "shop.order.cancelledrefund-on-cancel, pausedinvoicer.refundpaused",
    );
    expect(
      within(table)
        .getByRole("link", { name: "refund-on-cancel, paused" })
        .getAttribute("href"),
    ).toBe("/rules?rule=refund-on-cancel");
    // A retrying lane keeps its offline note.
    expect(rows[3]?.textContent).toBe(
      "shop.customer.creatednotes-to-crmcrm.upsert_contact, crm offline<1",
    );
  });

  it("lets the keyboard scroll the lanes", async () => {
    await renderDashboard({
      path: "/apps?view=lanes",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    const region = screen.getByRole("region", { name: "Rule lanes" });
    expect(region.tabIndex).toBe(0);
  });

  it("keeps the rules that touch the filtered apps", async () => {
    await renderDashboard({
      path: "/apps?view=lanes&q=mail",
      apps,
      traffic,
      tokens: [],
      rules,
    });
    expect(screen.getByText(/^Busiest first/).textContent).toBe(
      "Busiest first. 2 of 6 rules. Reads left to right: event, rule, action.",
    );
  });

  it("says how to add a rule when there are none", async () => {
    await renderDashboard({
      path: "/apps?view=lanes",
      apps,
      traffic,
      tokens: [],
      rules: ruleSetOf([]),
    });
    expect(
      screen.getByRole("tabpanel", { name: "Rule lanes" }).textContent,
    ).toContain(
      "No rules yet. Rules live in git: add one, then run koopla rules apply.",
    );
  });
});
