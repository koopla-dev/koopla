// Settings › Pairing and tokens: an MCP server's bearer token
// (design/specs/dashboard-settings-server-credential.md), on the whole
// dashboard with a fake hub API.
import type {
  App,
  McpSync,
  Problem,
  ServerCredential,
} from "@koopla/spec/types";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { ciToken, FakeHubApi, mcpSync, problem, token } from "./hub-api.js";
import { app, renderDashboard } from "./render.js";

const MAILER_URL = "https://mailer.acme.internal/mcp";
const SENTINEL = `sk_sentinel_${"f00d".repeat(8)}`;

const mcpApp = (id: string, url: string | undefined): App => ({
  ...app(id, "mcp"),
  transport: url === undefined ? { kind: "mcp" } : { kind: "mcp", url },
});

const credential = (
  state: ServerCredential["state"] = "ok",
  origin = "https://mailer.acme.internal",
): ServerCredential => ({
  kind: "bearer",
  origin,
  setAt: "2026-12-12T10:00:00.000Z",
  state,
});

/** mailer's serving token: kpl_live_c1a8. */
const mailer = (patch: Parameters<typeof token>[1] = {}) =>
  token(
    "mailer",
    {
      scopes: ["actions:serve"],
      createdAt: "2026-12-07T09:00:00.000Z",
      ...patch,
    },
    0xc1a8,
  );
const budget = token("budget", {}, 1);
const shop = token("shop", {}, 3);
const MAILER = "kpl_live_c1a8…";

/** 502 mcp_unreachable with a reason (ADR-0030 §6). */
const unreachable = (reason: NonNullable<Problem["reason"]>, detail: string) =>
  problem(502, "mcp_unreachable", detail, { reason });

let hub: FakeHubApi;

beforeEach(() => {
  hub = new FakeHubApi();
  hub.tokens = [budget, mailer(), shop];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const APPS = [app("budget"), mcpApp("mailer", MAILER_URL), app("shop")];

const open = (apps: App[] | Error | "loading" = APPS) =>
  renderDashboard({ path: "/settings/pairing", api: hub.handle, apps });

const status = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
const table = () => screen.getByRole("table", { name: "App tokens" });
const row = (prefix: string) => {
  // The first match: the confirmation row repeats the prefix.
  const tr = within(table()).getAllByText(prefix)[0]?.closest("tr");
  if (!tr) throw new Error(`no row for ${prefix}`);
  return tr;
};
/** The row after the token's: its credential line, when it has one. */
const lineOf = (prefix: string): HTMLElement => {
  const next = row(prefix).nextElementSibling;
  if (!(next instanceof HTMLElement)) throw new Error(`no row after ${prefix}`);
  return next;
};
/** The token's row is followed by a credential line, not a panel or a row. */
const hasLine = (prefix: string) => {
  const next = row(prefix).nextElementSibling;
  return (
    next instanceof HTMLElement &&
    next.querySelector("td.tokens-span") !== null &&
    next.querySelector("section") === null
  );
};
const credentialButton = (app = "mailer") =>
  screen.getByRole("button", {
    name: new RegExp(`^(Set|Replace) bearer token for ${app}$`),
  });
const panel = () => screen.getByRole("region", { name: /^Bearer token for/ });
const queryPanel = () =>
  screen.queryByRole("region", { name: /^Bearer token for/ });
const field = () =>
  within(panel()).getByLabelText<HTMLInputElement>("Bearer token");
const saveButton = () =>
  within(panel()).getByRole("button", { name: /^(Save token|Saving…)$/ });
const alertLine = () =>
  within(panel())
    .getAllByRole("alert")
    .map((a) => a.textContent)
    .join("");

type User = ReturnType<typeof userEvent.setup>;

async function openPanel(user: User, app = "mailer") {
  await within(table()).findByText(MAILER);
  await user.click(credentialButton(app));
  return panel();
}

async function paste(user: User, value: string) {
  await user.click(field());
  await user.paste(value);
}

async function saveWith(user: User, value = SENTINEL) {
  await paste(user, value);
  await user.click(saveButton());
}

/** Waits for the panel to close after a save. */
const closed = () =>
  waitFor(() => {
    expect(queryPanel()).toBeNull();
  });

describe("the credential line: which rows get one (spec §1)", () => {
  it("sits under the serving token's row only, as its own row", async () => {
    hub.tokens = [budget, mailer(), ciToken("mailer").token, shop];
    await open();
    await within(table()).findByText(MAILER);
    expect(hasLine(MAILER)).toBe(true);
    expect(row(MAILER).className).toContain("pb-6");
    const cell = lineOf(MAILER).querySelector("td");
    expect(cell?.getAttribute("colspan")).toBe("5");
    expect(cell?.className).toContain("col-span-full");
    expect(cell?.className).toContain("tokens-span");
    for (const prefix of ["kpl_live_0001…", "kpl_ci_55f1…", "kpl_live_0003…"]) {
      expect(hasLine(prefix)).toBe(false);
      expect(row(prefix).className).toContain("pb-11");
    }
  });

  it("gives only the newest serving token a button; an older one with a credential shows its state", async () => {
    const older = token(
      "mailer",
      {
        scopes: ["actions:serve"],
        createdAt: "2026-12-01T09:00:00.000Z",
        serverCredential: credential(),
      },
      0x0b0b,
    );
    hub.tokens = [mailer(), older];
    await open();
    await within(table()).findByText(MAILER);
    expect(within(lineOf(MAILER)).getAllByRole("button")).toContain(
      credentialButton(),
    );
    const old = lineOf("kpl_live_0b0b…");
    expect(old.textContent).toMatch(/^Bearer token · set Dec 12/);
    expect(within(old).queryByRole("button")).toBeNull();
  });

  it("gives a stdio MCP server's token no line", async () => {
    await open([app("budget"), mcpApp("mailer", undefined), app("shop")]);
    await within(table()).findByText(MAILER);
    expect(hasLine(MAILER)).toBe(false);
  });

  it.each([
    ["loading", "loading" as const],
    ["failed", new Error("down")],
  ])(
    "while the apps are %s: a credential's state with no button, no line otherwise",
    async (_, apps) => {
      hub.tokens = [
        budget,
        mailer({ serverCredential: credential("other_origin") }),
        token("notes", { scopes: ["actions:serve"] }, 2),
      ];
      await open(apps);
      await within(table()).findByText(MAILER);
      const line = lineOf(MAILER);
      expect(line.textContent).toBe(
        "Bearer token for mailer.acme.internal · the server moved, so it isn't sent",
      );
      expect(within(line).queryByRole("button")).toBeNull();
      expect(hasLine("kpl_live_0002…")).toBe(false);
    },
  );
});

describe("the credential line: four states (spec §2)", () => {
  it("no bearer token: quiet, with Set", async () => {
    await open();
    await within(table()).findByText(MAILER);
    const text = within(lineOf(MAILER)).getByText("No sign-in or bearer token");
    expect(text.tagName).toBe("P");
    expect(text.className).toContain("text-text-subtle");
    const button = credentialButton();
    expect(button.textContent).toBe("Set bearer token");
    expect(button.getAttribute("aria-label")).toBe(
      "Set bearer token for mailer",
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(
      `credential-panel-${mailer().id}`,
    );
  });

  it("set: its date, with Replace", async () => {
    hub.tokens = [mailer({ serverCredential: credential() })];
    await open();
    await within(table()).findByText(MAILER);
    const line = lineOf(MAILER);
    expect(line.querySelector("p")?.textContent).toBe(
      "Bearer token · set Dec 12",
    );
    expect(line.querySelector("p")?.className).toContain("text-text-muted");
    const time = within(line).getByText("Dec 12");
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("dateTime")).toBe("2026-12-12T10:00:00.000Z");
    expect(time.getAttribute("title")).toMatch(/^December 12, 2026 at /);
    expect(credentialButton().textContent).toBe("Replace bearer token");
  });

  it("unreadable: a warning in words, with Replace", async () => {
    hub.tokens = [mailer({ serverCredential: credential("unreadable") })];
    await open();
    await within(table()).findByText(MAILER);
    const line = lineOf(MAILER);
    expect(line.querySelector("p")?.textContent).toBe(
      "Bearer token unreadable · sealed with another key file",
    );
    expect(
      within(line).getByText("Bearer token unreadable").className,
    ).toContain("text-status-warning");
    expect(line.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(credentialButton().textContent).toBe("Replace bearer token");
  });

  it("for another address: both hosts, as the CLI shows them", async () => {
    hub.tokens = [
      mailer({
        serverCredential: credential(
          "other_origin",
          "https://old.acme.internal",
        ),
      }),
    ];
    await open();
    await within(table()).findByText(MAILER);
    const line = lineOf(MAILER);
    expect(line.querySelector("p")?.textContent).toBe(
      "Bearer token for old.acme.internal · mailer moved to mailer.acme.internal, so it isn't sent",
    );
    const old = within(line).getByText("old.acme.internal");
    expect(old.tagName).toBe("BDI");
    expect(old.className).toContain("font-mono");
    expect(old.className).toContain("break-all");
    expect(old.parentElement?.className).toContain("text-status-warning");
    expect(credentialButton().textContent).toBe("Replace bearer token");
  });

  it("writes an origin that isn't https:// in full", async () => {
    hub.tokens = [
      mailer({
        serverCredential: credential("other_origin", "http://127.0.0.1:4101"),
      }),
    ];
    await open([mcpApp("mailer", "http://127.0.0.1:4102/mcp")]);
    await within(table()).findByText(MAILER);
    expect(lineOf(MAILER).querySelector("p")?.textContent).toBe(
      "Bearer token for http://127.0.0.1:4101 · mailer moved to http://127.0.0.1:4102, so it isn't sent",
    );
  });
});

describe("the panel (spec §3.1)", () => {
  it("opens under the line with the field focused, and the button gone", async () => {
    const user = userEvent.setup();
    await open();
    const region = await openPanel(user);
    expect(region.id).toBe(`credential-panel-${mailer().id}`);
    expect(region.tagName).toBe("SECTION");
    expect(region.closest("tr")?.previousElementSibling).toBe(lineOf(MAILER));
    expect(within(region).getByRole("heading", { level: 3 }).textContent).toBe(
      "Bearer token for mailer",
    );
    expect(region.textContent).toContain(
      "The hub sends it to mailer.acme.internal with every request, and keeps it sealed: nobody can read it back, here or through the API.",
    );
    expect(region.textContent).not.toContain("The current token stays");
    expect(document.activeElement).toBe(field());
    expect(
      screen.queryByRole("button", { name: /bearer token for mailer$/ }),
    ).toBeNull();

    const input = field();
    expect(input.type).toBe("password");
    expect(input.name).toBe("bearer");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.getAttribute("autocapitalize")).toBe("off");
    expect(input.getAttribute("autocorrect")).toBe("off");
    expect(input.placeholder).toBe("Paste the token");
    expect(
      document.getElementById(input.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(
      'Paste the token alone, without "Bearer ". Give the hub one that can do only what your rules need.',
    );
    expect(saveButton().hasAttribute("disabled")).toBe(false);
  });

  it("Show switches the field to text and back, keeping focus on itself", async () => {
    const user = userEvent.setup();
    await open();
    await openPanel(user);
    const show = within(panel()).getByRole("button", {
      name: "Show bearer token",
    });
    expect(show.textContent).toBe("Show");
    await user.click(show);
    expect(field().type).toBe("text");
    expect(show.textContent).toBe("Hide");
    expect(show.getAttribute("aria-label")).toBe("Hide bearer token");
    expect(document.activeElement).toBe(show);
    await user.click(show);
    expect(field().type).toBe("password");
  });

  it("Replace from unreadable: says the current token stays, and why it's unreadable", async () => {
    const user = userEvent.setup();
    hub.tokens = [mailer({ serverCredential: credential("unreadable") })];
    await open();
    await openPanel(user);
    expect(panel().textContent).toContain(
      "nobody can read it back, here or through the API. The current token stays until this one works.",
    );
    expect(panel().textContent).toContain(
      "The hub can't open the stored token: it was sealed with another key file. If the hub started with the wrong --sealing-key-file, restart it with the right one and the token comes back. If the key file is lost, paste the token again here.",
    );
    expect(within(panel()).getByText("--sealing-key-file").tagName).toBe(
      "CODE",
    );
  });

  it("Replace for another address: names both", async () => {
    const user = userEvent.setup();
    hub.tokens = [
      mailer({
        serverCredential: credential(
          "other_origin",
          "https://old.acme.internal",
        ),
      }),
    ];
    await open();
    await openPanel(user);
    expect(panel().textContent).toContain(
      "The stored token was given for old.acme.internal, and mailer is now at mailer.acme.internal, so the hub doesn't send it there. Paste a token for the new address.",
    );
  });

  it("Replace from set: no state note", async () => {
    const user = userEvent.setup();
    hub.tokens = [mailer({ serverCredential: credential() })];
    await open();
    await openPanel(user);
    expect(panel().textContent).toContain("The current token stays");
    expect(panel().querySelector("svg")).toBeNull();
  });
});

describe("closing it (spec §3, §4)", () => {
  it("Cancel and Esc close it, drop the value and focus the button", async () => {
    const user = userEvent.setup();
    await open();
    await openPanel(user);
    await paste(user, SENTINEL);
    await user.click(within(panel()).getByRole("button", { name: "Cancel" }));
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(credentialButton());

    await user.click(credentialButton());
    expect(field().value).toBe("");
    await paste(user, SENTINEL);
    await user.keyboard("{Escape}");
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(credentialButton());
    await user.click(credentialButton());
    expect(field().value).toBe("");
    expect(field().type).toBe("password");
  });

  it("opens one at a time: another row's closes the first and drops its value", async () => {
    const user = userEvent.setup();
    hub.tokens = [
      token("docs", { scopes: ["actions:serve"] }, 0xd0c5),
      mailer(),
    ];
    await open([
      mcpApp("docs", "https://docs.acme.internal/mcp"),
      mcpApp("mailer", MAILER_URL),
    ]);
    await openPanel(user);
    await paste(user, SENTINEL);
    await user.click(credentialButton("docs"));
    expect(
      screen.getAllByRole("region", { name: /^Bearer token for/ }),
    ).toEqual([panel()]);
    expect(panel().textContent).toContain("docs.acme.internal");
    await user.click(credentialButton("mailer"));
    expect(field().value).toBe("");
  });

  it("Revoke on the same row closes it and opens the confirmation under the line", async () => {
    const user = userEvent.setup();
    await open();
    await openPanel(user);
    await paste(user, SENTINEL);
    await user.click(
      within(row(MAILER)).getByRole("button", { name: /^Revoke token for/ }),
    );
    expect(queryPanel()).toBeNull();
    const confirm = lineOf(MAILER).nextElementSibling;
    expect(confirm?.textContent).toContain("Revoke mailer's token");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" }),
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(credentialButton());
    expect(field().value).toBe("");
  });

  it("leaving the page drops it", async () => {
    const user = userEvent.setup();
    const { router } = await open();
    await openPanel(user);
    await paste(user, SENTINEL);
    await act(() => router.navigate({ to: "/apps" }));
    await act(() => router.navigate({ to: "/settings/pairing" }));
    await within(table()).findByText(MAILER);
    expect(queryPanel()).toBeNull();
    expect(document.querySelector("input[name='bearer']")).toBeNull();
  });
});

describe("checking before anything is sent (spec §3.2)", () => {
  it.each([
    ["empty", "", "Paste the bearer token first."],
    ["spaces only", "   \n", "Paste the bearer token first."],
    [
      'with "Bearer "',
      "bearer abc",
      'Paste the token alone, without "Bearer " in front.',
    ],
    [
      "with a space",
      "abc def",
      "That isn't a bearer token: it has spaces or characters a header can't carry.",
    ],
    [
      "too long",
      "a".repeat(4097),
      "That's longer than a bearer token can be (4,096 characters).",
    ],
  ])(
    "%s: explains, sends nothing and keeps focus",
    async (_, value, message) => {
      const user = userEvent.setup();
      await open();
      await openPanel(user);
      if (value !== "") await paste(user, value);
      await user.click(saveButton());
      expect(alertLine()).toBe(message);
      expect(field().getAttribute("aria-invalid")).toBe("true");
      const [error, help] = (
        field().getAttribute("aria-describedby") ?? ""
      ).split(" ");
      expect(document.getElementById(error ?? "")?.textContent).toBe(message);
      expect(document.getElementById(help ?? "")?.textContent).toMatch(
        /^Paste the token alone/,
      );
      expect(document.activeElement).toBe(field());
      expect(hub.credentialRequests).toEqual([]);

      await user.type(field(), "x");
      expect(alertLine()).toBe("");
      expect(field().getAttribute("aria-invalid")).toBeNull();
    },
  );

  it("trims the value, and Enter in the field saves", async () => {
    const user = userEvent.setup();
    await open();
    await openPanel(user);
    await paste(user, `  ${SENTINEL}\n`);
    await user.keyboard("{Enter}");
    await closed();
    expect(hub.credentialRequests).toEqual([
      { id: mailer().id, body: { bearer: SENTINEL } },
    ]);
  });
});

describe("saving (spec §3.3)", () => {
  it("says Saving…, holds everything but Show, then names the host after 200 ms", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    hub.credentialAnswer = "never";
    await open();
    await openPanel(user);
    await saveWith(user);
    expect(saveButton().textContent).toBe("Saving…");
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    expect(saveButton().className).toContain("aria-disabled:cursor-progress");
    const cancel = within(panel()).getByRole("button", { name: "Cancel" });
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    expect(field().readOnly).toBe(true);
    expect(field().disabled).toBe(false);
    expect(panel().getAttribute("aria-busy")).toBe("true");
    expect(panel().textContent).not.toContain("Checking it with");

    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(within(panel()).getByText(/^Checking it with/).textContent).toBe(
      "Checking it with mailer.acme.internal…",
    );
    expect(status()).toBe("Checking it with mailer.acme.internal…");

    await user.click(saveButton());
    await user.click(cancel);
    await user.keyboard("{Escape}");
    expect(panel()).toBeTruthy();
    expect(hub.credentialRequests).toHaveLength(1);
    await user.click(
      within(panel()).getByRole("button", { name: "Show bearer token" }),
    );
    expect(field().type).toBe("text");
  });
});

describe("saved (spec §3.4)", () => {
  it("closes once the tokens are refetched, updates the line, focuses Replace and announces", async () => {
    const user = userEvent.setup();
    // The refetch after the PUT waits until the test lets it through.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetch } = await renderDashboard({
      path: "/settings/pairing",
      apps: APPS,
      api: (url, init) =>
        hub.credentialRequests.length > 0 && url === "/api/v1/tokens"
          ? gate.then(() => hub.handle(url, init))
          : hub.handle(url, init),
    });
    await openPanel(user);
    await saveWith(user);
    await waitFor(() => {
      expect(
        fetch.mock.calls.filter(([url]) => url === "/api/v1/tokens"),
      ).toHaveLength(2);
    });
    expect(saveButton().textContent).toBe("Saving…");
    expect(lineOf(MAILER).querySelector("p")?.textContent).toBe(
      "No sign-in or bearer token",
    );
    release();
    await closed();
    // Closed only once the row had its new state.
    expect(lineOf(MAILER).querySelector("p")?.textContent).toMatch(
      /^Bearer token · set /,
    );
    expect(document.activeElement).toBe(credentialButton());
    expect(credentialButton().textContent).toBe("Replace bearer token");
    expect(status()).toBe(
      "Bearer token for mailer saved. The server listed its 2 tools, with no change.",
    );
    expect(fetch.mock.calls.some(([url]) => url === "/api/v1/apps")).toBe(true);
  });

  it("announces a published version", async () => {
    const user = userEvent.setup();
    hub.credentialSync = mcpSync("mailer", {
      outcome: "published",
      version: "1.0.1",
      tools: 3,
    });
    await open();
    await openPanel(user);
    await saveWith(user);
    await closed();
    expect(status()).toBe(
      "Bearer token for mailer saved. The server listed 3 tools, published as mailer@1.0.1.",
    );
  });

  const paused: McpSync = mcpSync("mailer", {
    outcome: "published",
    version: "2.0.0",
    previous: "1.0.0",
    rules: {
      using: 1,
      paused: [
        {
          rule: "receipt-on-order",
          on: "shop.order.paid",
          call: "mailer.send",
          findings: [
            {
              code: "field_removed",
              effect: "breaking",
              at: "/actions/send/input",
              path: ["to"],
              reason: "was removed",
              rules: [{ rule: "receipt-on-order", fields: ["to"] }],
            },
          ],
        },
      ],
    },
  });

  it("stays open when rules paused, with links to them and Done", async () => {
    const user = userEvent.setup();
    hub.credentialSync = paused;
    await open();
    await openPanel(user);
    await saveWith(user);
    const heading = await within(panel()).findByRole("heading", {
      name: "Bearer token for mailer saved",
    });
    expect(heading.textContent).toBe("✓ Bearer token for mailer saved");
    expect(document.activeElement).toBe(heading);
    expect(panel().textContent).toContain(
      "The server listed 2 tools, published as mailer@2.0.0. That version paused 1 rule that calls mailer, and its events are held until it's fixed.",
    );
    const link = within(panel()).getByRole("link", {
      name: "receipt-on-order",
    });
    expect(link.getAttribute("href")).toBe("/rules/receipt-on-order");
    expect(link.getAttribute("target")).toBeNull();
    expect(status()).toBe(
      "Bearer token for mailer saved. The server listed 2 tools, published as mailer@2.0.0. That version paused 1 rule that calls mailer, and its events are held until it's fixed.",
    );
    // The line has already changed under it.
    expect(lineOf(MAILER).querySelector("p")?.textContent).toMatch(
      /^Bearer token · set /,
    );
    expect(document.querySelector("input[name='bearer']")).toBeNull();

    await user.click(within(panel()).getByRole("button", { name: "Done" }));
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(credentialButton());
  });

  it("Esc works like Done once saved", async () => {
    const user = userEvent.setup();
    hub.credentialSync = paused;
    await open();
    await openPanel(user);
    await saveWith(user);
    await within(panel()).findByRole("button", { name: "Done" });
    await user.keyboard("{Escape}");
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(credentialButton());
  });
});

describe("failed (spec §3.5)", () => {
  it.each([
    [
      "the server refused the token",
      () => unreachable("authorization_refused", "It answered 401."),
      "mailer.acme.internal refused this token. Check it with whoever runs the server.",
    ],
    [
      "the server needs a token",
      () => unreachable("authorization", "It answered 403."),
      "mailer.acme.internal refused this token. Check it with whoever runs the server.",
    ],
    [
      "the server didn't answer",
      () =>
        unreachable("timeout", "The server didn't answer within 10 seconds."),
      "The hub couldn't reach mailer.acme.internal: The server didn't answer within 10 seconds.",
    ],
    [
      "the hub refused the value",
      () =>
        problem(422, "server_credential_invalid", "bearer must match ^[!-~]+$"),
      "The hub didn't accept this token: bearer must match ^[!-~]+$.",
    ],
    [
      "the token no longer serves",
      () => problem(409, "not_serving_token", "It isn't the serving token."),
      "This token no longer calls mailer: the server was paired again or changed.",
    ],
    [
      "another error",
      () => problem(500, "internal", "The database is locked."),
      "Couldn't save the token: The database is locked.",
    ],
  ])("%s: says why, keeps the value and selects it", async (_, answer, why) => {
    for (const replace of [false, true]) {
      const user = userEvent.setup();
      hub = new FakeHubApi();
      hub.tokens = [
        mailer(replace ? { serverCredential: credential() } : {}),
        shop,
      ];
      hub.credentialAnswer = answer();
      await open();
      await openPanel(user);
      await saveWith(user);
      await waitFor(() => {
        expect(alertLine()).toBe(
          `${why} ${replace ? "Nothing was stored, and the current token stays." : "Nothing was stored."}`,
        );
      });
      expect(field().value).toBe(SENTINEL);
      expect(document.activeElement).toBe(field());
      expect(field().selectionStart).toBe(0);
      expect(field().selectionEnd).toBe(SENTINEL.length);
      expect(field().getAttribute("aria-describedby")?.split(" ")).toHaveLength(
        2,
      );
      expect(saveButton().textContent).toBe("Save token");
      expect(field().readOnly).toBe(false);
      cleanup();
    }
  });

  it("shows hub text as text", async () => {
    const user = userEvent.setup();
    hub.credentialAnswer = unreachable("tls", "<b>bad</b> certificate");
    await open();
    await openPanel(user);
    await saveWith(user);
    await waitFor(() => {
      expect(alertLine()).toContain("<b>bad</b> certificate.");
    });
    expect(within(panel()).queryByText("bad")).toBeNull();
  });

  it("409 refetches the tokens and the apps", async () => {
    const user = userEvent.setup();
    hub.credentialAnswer = problem(409, "not_serving_token", "Not serving.");
    const { fetch } = await open();
    await openPanel(user);
    const lists = hub.requests.filter((r) => r === "GET /api/v1/tokens").length;
    await saveWith(user);
    await waitFor(() => {
      expect(
        hub.requests.filter((r) => r === "GET /api/v1/tokens").length,
      ).toBeGreaterThan(lists);
    });
    expect(fetch.mock.calls.some(([url]) => url === "/api/v1/apps")).toBe(true);
  });

  it("a network failure says try again and refetches the tokens", async () => {
    const user = userEvent.setup();
    hub.credentialAnswer = new TypeError("Failed to fetch");
    await open();
    await openPanel(user);
    const lists = hub.requests.filter((r) => r === "GET /api/v1/tokens").length;
    await saveWith(user);
    await waitFor(() => {
      expect(alertLine()).toBe("Couldn't reach the hub. Try again.");
    });
    expect(field().value).toBe(SENTINEL);
    await waitFor(() => {
      expect(
        hub.requests.filter((r) => r === "GET /api/v1/tokens").length,
      ).toBeGreaterThan(lists);
    });
  });

  it("404 closes it, drops the value, announces and focuses as a revoke does", async () => {
    const user = userEvent.setup();
    hub.credentialAnswer = problem(404, "token_not_found", "No such token.");
    await open();
    await openPanel(user);
    await saveWith(user);
    await closed();
    expect(status()).toBe(
      "That token is no longer active, so nothing was stored.",
    );
    expect(document.activeElement).toBe(
      within(row("kpl_live_0003…")).getByRole("button", {
        name: /^Revoke token for shop/,
      }),
    );
    expect(document.querySelector("input[name='bearer']")).toBeNull();
  });

  it("a 401 shows the sign-in panel", async () => {
    const user = userEvent.setup();
    hub.credentialAnswer = problem(401, "unauthenticated", "Sign in again.");
    const rendered = await open();
    rendered.queryClient.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.action.error instanceof ApiError &&
        event.action.error.status === 401
      )
        rendered.live.set({ phase: "signedOut", sessionEnded: true });
    });
    await openPanel(user);
    await saveWith(user);
    await screen.findByLabelText("Operator token");
  });
});

describe("the secret stays in the field (spec §3.6)", () => {
  const caches = (rendered: Awaited<ReturnType<typeof open>>) => ({
    queries: JSON.stringify(
      rendered.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state),
    ),
    mutations: rendered.queryClient
      .getMutationCache()
      .getAll()
      .map((m) => m.state),
  });
  const stored = () =>
    [localStorage, sessionStorage]
      .flatMap((s) => Object.keys(s).map((k) => `${k}=${s.getItem(k) ?? ""}`))
      .join(" ");

  it("is in neither cache, storage, the URL nor the page after a save", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await openPanel(user);
    await saveWith(user);
    await closed();
    const { queries, mutations } = caches(rendered);
    expect(queries).toContain(mailer().id);
    expect(queries).not.toContain(SENTINEL);
    expect(mutations.map((m) => m.variables)).toEqual([mailer().id]);
    expect(JSON.stringify(mutations)).not.toContain(SENTINEL);
    expect(stored()).not.toContain(SENTINEL);
    expect(rendered.router.state.location.href).not.toContain(SENTINEL);
    expect(document.body.textContent).not.toContain(SENTINEL);
    expect(
      [...document.querySelectorAll("input")].map((i) => i.value),
    ).not.toContain(SENTINEL);
    // It went to the hub, once.
    expect(hub.credentialRequests).toEqual([
      { id: mailer().id, body: { bearer: SENTINEL } },
    ]);
  });

  it("stays only in the field after a failure", async () => {
    const user = userEvent.setup();
    hub.credentialAnswer = unreachable("authorization_refused", "401.");
    const rendered = await open();
    await openPanel(user);
    await saveWith(user);
    await waitFor(() => {
      expect(alertLine()).toMatch(/refused this token/);
    });
    const { queries, mutations } = caches(rendered);
    expect(queries).not.toContain(SENTINEL);
    expect(mutations.map((m) => m.variables)).toEqual([mailer().id]);
    expect(JSON.stringify(mutations)).not.toContain(SENTINEL);
    expect(document.body.textContent).not.toContain(SENTINEL);
    expect(field().value).toBe(SENTINEL);
  });
});

describe("Revoke for an MCP server's token (spec §5)", () => {
  it("without a credential: the server's words, and no line after", async () => {
    const user = userEvent.setup();
    await open();
    await within(table()).findByText(MAILER);
    await user.click(
      within(row(MAILER)).getByRole("button", {
        name: `Revoke token for mailer (${MAILER})`,
      }),
    );
    const confirm = lineOf(MAILER).nextElementSibling;
    expect(confirm?.textContent).toContain(`Revoke mailer's token ${MAILER}?`);
    expect(confirm?.textContent).toContain(
      "The hub stops calling mailer's tools from the next call, and rules that call them are refused. To connect it again, pair the server with koopla pair --mcp.",
    );
    expect(
      within(confirm as HTMLElement).getByText("koopla pair --mcp").tagName,
    ).toBe("CODE");
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await waitFor(() => {
      expect(status()).toBe("Token for mailer revoked.");
    });
    expect(hasLine(MAILER)).toBe(false);
  });

  it("with a credential: says it's deleted, and the line says so after", async () => {
    const user = userEvent.setup();
    hub.tokens = [mailer({ serverCredential: credential("unreadable") }), shop];
    await open();
    await within(table()).findByText(MAILER);
    await user.click(
      within(row(MAILER)).getByRole("button", { name: /^Revoke token for/ }),
    );
    const confirm = lineOf(MAILER).nextElementSibling;
    expect(confirm?.textContent).toContain(
      "The hub stops calling mailer's tools from the next call, and deletes the bearer token it keeps for mailer. To connect it again, pair the server with koopla pair --mcp and give the token again.",
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await waitFor(() => {
      expect(status()).toBe(
        "Token for mailer revoked, and its bearer token deleted.",
      );
    });
    const line = lineOf(MAILER);
    expect(line.textContent).toBe("Bearer token deleted");
    expect(within(line).getByText("Bearer token deleted").className).toContain(
      "text-text-subtle",
    );
    expect(within(line).queryByRole("button")).toBeNull();
    expect(row(MAILER).textContent).toContain("Revoked just now");
  });

  it("keeps the failure line's words: the token still works", async () => {
    const user = userEvent.setup();
    hub.tokens = [mailer({ serverCredential: credential() })];
    hub.revokeAnswer = problem(500, "internal", "The database is locked.");
    await open();
    await within(table()).findByText(MAILER);
    await user.click(
      within(row(MAILER)).getByRole("button", { name: /^Revoke token for/ }),
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await waitFor(() => {
      expect(
        within(lineOf(MAILER).nextElementSibling as HTMLElement).getByRole(
          "alert",
        ).textContent,
      ).toBe("Couldn't revoke: The database is locked. The token still works.");
    });
  });

  it("an ordinary app token keeps its words", async () => {
    const user = userEvent.setup();
    await open();
    await within(table()).findByText("kpl_live_0003…");
    await user.click(
      within(row("kpl_live_0003…")).getByRole("button", {
        name: /^Revoke token for shop/,
      }),
    );
    expect(
      screen.getByText(/^The app can't reach the hub with it/),
    ).toBeTruthy();
  });
});
