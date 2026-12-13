// Settings › Pairing and tokens (BORG-438 spec §1–§5), on the whole dashboard
// with a fake hub API.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { queryKeys } from "../src/api/queries.js";
import { anApp } from "./data.js";
import { FakeHubApi, problem, token } from "./hub-api.js";
import { renderDashboard } from "./render.js";

let hub: FakeHubApi;

beforeEach(() => {
  hub = new FakeHubApi();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (path = "/settings/pairing") =>
  renderDashboard({ path, api: hub.handle });

const status = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
const createButton = () =>
  screen.getByRole("button", {
    name: /^(Create pairing code|New code|Creating…)$/,
  });
const codeCard = () => screen.getByRole("region", { name: "Pair a new app" });
const table = () => screen.getByRole("table", { name: "App tokens" });

async function createCode(user: ReturnType<typeof userEvent.setup>) {
  await user.click(createButton());
  await screen.findByText("KPL-7Q4-M2X");
}

describe("the page", () => {
  it("opens Pairing and tokens from /settings, under the hub's name", async () => {
    const { router } = await open("/settings");
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/pairing");
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Settings",
    );
    expect(screen.getByText("hub.local · self-hosted · v0.1.0")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([
      "General",
      "Pairing and tokens",
      "Members",
      "Notifications",
    ]);
    expect(
      links
        .map((l) => l.textContent)
        .filter((_, i) => links[i]?.hasAttribute("aria-current")),
    ).toEqual(["Pairing and tokens"]);
  });
});

describe("the pairing card", () => {
  it("starts with no code", async () => {
    await open();
    expect(within(codeCard()).getByText("No code yet")).toBeTruthy();
    expect(
      within(codeCard()).getByText("koopla pair --code KPL-•••-•••"),
    ).toBeTruthy();
    expect(createButton().textContent).toBe("Create pairing code");
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
  });

  it("creates a code, keeps focus on the button and announces it", async () => {
    // Only Date is fake, and it stands still: the answer and the render fall
    // in the same second, so the countdown reads 10:00 however slow the run.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 6, 15, 20, 15));
    const user = userEvent.setup();
    await open();
    await createCode(user);

    expect(hub.requests).toContain("POST /api/v1/pairing-codes");
    expect(
      within(codeCard()).getByText("koopla pair --code KPL-7Q4-M2X"),
    ).toBeTruthy();
    expect(within(codeCard()).getByText(/^Expires in/).textContent).toBe(
      "Expires in 10:00 · single use",
    );
    expect(createButton().textContent).toBe("New code");
    expect(document.activeElement).toBe(createButton());
    expect(status()).toBe(
      "Pairing code K P L - 7 Q 4 - M 2 X created. It expires in 10 minutes.",
    );
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
  });

  it("says Creating… and ignores clicks until the hub answers", async () => {
    const user = userEvent.setup();
    hub.createAnswer = "never";
    await open();
    await user.click(createButton());
    expect(createButton().textContent).toBe("Creating…");
    expect(createButton().getAttribute("aria-disabled")).toBe("true");
    await user.click(createButton());
    expect(
      hub.requests.filter((r) => r === "POST /api/v1/pairing-codes"),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(createButton());
  });

  it.each([
    [new TypeError("Failed to fetch"), "Couldn't reach the hub. Try again."],
    [
      problem(500, "internal", "The database can't be written."),
      "Couldn't create a code: The database can't be written.",
    ],
  ])("shows why creating failed", async (answer, text) => {
    const user = userEvent.setup();
    hub.createAnswer = answer;
    await open();
    await user.click(createButton());
    const alert = await within(codeCard()).findByText(text);
    expect(alert.getAttribute("role")).toBe("alert");
    expect(createButton().getAttribute("aria-disabled")).toBeNull();
    expect(within(codeCard()).getByText("No code yet")).toBeTruthy();
  });

  it("counts down each second, warns at a minute and expires at 0:00 without the hub", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await open();
    // On a whole second, so the countdown's rounding is exact; the test runs
    // well within a second of real time.
    vi.setSystemTime(new Date(2026, 11, 6, 15, 20, 15));
    await createCode(user);
    const requests = hub.requests.length;

    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(within(codeCard()).getByText("9:59")).toBeTruthy();
    // Jump the clock, then tick once: running 539 s of ticks takes long
    // enough in real time that shouldAdvanceTime would add a second.
    vi.setSystemTime(Date.now() + 538_000);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(within(codeCard()).getByText("1:00")).toBeTruthy();
    expect(status()).toBe("The pairing code expires in 1 minute.");
    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(
      within(codeCard()).getByText("Expired. Create a new code."),
    ).toBeTruthy();
    expect(within(codeCard()).getByText("KPL-7Q4-M2X").className).toContain(
      "line-through",
    );
    expect(
      within(codeCard()).getByText("koopla pair --code KPL-•••-•••"),
    ).toBeTruthy();
    expect(createButton().textContent).toBe("Create pairing code");
    expect(status()).toBe("The pairing code expired.");
    expect(hub.requests.length).toBe(requests);
  });

  it("shows when the code was used, once the stream says codes changed", async () => {
    const user = userEvent.setup();
    const { queryClient } = await open();
    await createCode(user);
    const id = [...hub.codes.keys()][0] ?? "";

    hub.use(id, "notes", "2026-12-06T13:27:00.000Z");
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.pairingCode(id).slice(0, 1),
      }),
    );

    const used = await within(codeCard()).findByText(/^Used by notes at/);
    expect(used.textContent).toMatch(/^✓ Used by notes at \d\d:\d\d$/);
    expect(within(codeCard()).getByText("KPL-7Q4-M2X").className).toContain(
      "text-text-muted",
    );
    expect(createButton().textContent).toBe("Create pairing code");
    expect(status()).toBe("notes paired. Its token is in the list.");
  });

  it("shows Expired when the hub no longer has the code", async () => {
    const user = userEvent.setup();
    const { queryClient } = await open();
    await createCode(user);
    hub.codes.clear();
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["pairing-codes"] }),
    );
    expect(
      await within(codeCard()).findByText("Expired. Create a new code."),
    ).toBeTruthy();
  });

  it("New code replaces the shown code", async () => {
    const user = userEvent.setup();
    await open();
    await createCode(user);
    await user.click(createButton());
    await waitFor(() => {
      expect(within(codeCard()).queryByText("KPL-7Q4-M2X")).toBeNull();
    });
    expect(createButton().textContent).toBe("New code");
  });

  it("keeps the code in memory across pages, never in storage", async () => {
    const user = userEvent.setup();
    const { router } = await open();
    await createCode(user);
    await act(() => router.navigate({ to: "/apps" }));
    await act(() => router.navigate({ to: "/settings/pairing" }));
    expect(await screen.findByText("KPL-7Q4-M2X")).toBeTruthy();
    const stored = [localStorage, sessionStorage]
      .flatMap((s) => Object.keys(s).map((k) => s.getItem(k)))
      .join(" ");
    expect(stored).not.toContain("KPL-7Q4-M2X");
    // Coming back announces nothing new.
    expect(status()).not.toContain("expired");
  });

  it("copies the code and the command, and confirms each", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    await open();
    await createCode(user);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    await user.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenLastCalledWith("KPL-7Q4-M2X");
    await waitFor(() => {
      expect(status()).toBe("Code copied");
    });
    await user.click(screen.getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenLastCalledWith(
      "koopla pair --code KPL-7Q4-M2X",
    );
    await waitFor(() => {
      expect(status()).toBe("Command copied");
    });
  });

  it("selects the code when the clipboard isn't there", async () => {
    const user = userEvent.setup();
    await open();
    await createCode(user);
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    await user.click(screen.getByRole("button", { name: "Copy code" }));
    const alert = await within(codeCard()).findByText(
      /^Copy didn't work\. The code is selected: press (⌘C|Ctrl\+C)\.$/,
    );
    expect(alert.getAttribute("role")).toBe("alert");
    expect(window.getSelection()?.toString()).toBe("KPL-7Q4-M2X");
  });
});

describe("the token table", () => {
  const invoicer = token("invoicer", {
    scopes: [
      "actions:call:budget",
      "actions:call:mailer",
      "actions:serve",
      "contracts:publish",
      "events:publish",
      "events:publish:x",
    ],
    // The clock rounds down to 30 s, so this reads 2 min ago.
    lastUsedAt: new Date(Date.now() - 150_000).toISOString(),
  });
  const notes = token("notes", {}, 2);
  const shop = token("shop", { lastUsedAt: new Date().toISOString() }, 3);

  async function withTokens(...tokens: ReturnType<typeof token>[]) {
    hub.tokens = tokens;
    const rendered = await open();
    await within(table()).findByText(tokens[0]?.app ?? "");
    return rendered;
  }

  const row = (app: string) => {
    const cell = within(table()).getByText(app);
    const tr = cell.closest("tr");
    if (!tr) throw new Error(`no row for ${app}`);
    return tr;
  };

  it("labels an MCP server's token (MCP), from the apps the shell loads", async () => {
    hub.tokens = [token("mailer", { scopes: ["actions:serve"] }, 4), shop];
    await renderDashboard({
      path: "/settings/pairing",
      api: hub.handle,
      apps: [
        anApp("mailer", {
          transport: { kind: "mcp", url: "https://m.example" },
        }),
        anApp("shop"),
      ],
    });
    await within(table()).findByText("mailer");
    expect(within(row("mailer")).getByText("(MCP)").className).toContain(
      "text-text-muted",
    );
    expect(row("mailer").querySelector("[title]")?.getAttribute("title")).toBe(
      "mailer (MCP)",
    );
    expect(within(row("shop")).queryByText("(MCP)")).toBeNull();
  });

  it("lists each token with its app, prefix, scopes and times", async () => {
    await withTokens(invoicer, notes, shop);
    expect(screen.getByText("3 active")).toBeTruthy();
    expect(
      within(table())
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["App", "Scopes", "Created", "Last used", "Actions"]);
    expect(within(row("notes")).getByText("kpl_live_0002…")).toBeTruthy();
    expect(within(row("notes")).getByText("Never")).toBeTruthy();
    expect(within(row("shop")).getByText("just now")).toBeTruthy();
    expect(within(row("invoicer")).getByText("2 min ago")).toBeTruthy();
    const created = within(row("notes")).getByText("Nov 12");
    expect(created.tagName).toBe("TIME");
    expect(created.getAttribute("dateTime")).toBe("2026-11-12T09:00:00.000Z");
    expect(
      within(row("notes")).getByRole("button", {
        name: "Revoke token for notes (kpl_live_0002…)",
      }),
    ).toBeTruthy();
  });

  it("shows up to 3 scopes, and collapses more behind a toggle", async () => {
    const user = userEvent.setup();
    await withTokens(invoicer, notes);
    expect(within(row("notes")).getAllByText(/:/)).toHaveLength(3);
    expect(within(row("invoicer")).getAllByText(/^[a-z]+:/)).toHaveLength(2);

    const more = within(row("invoicer")).getByRole("button", {
      name: "Show 4 more scopes",
    });
    expect(more.textContent).toBe("+4 more");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await user.click(more);
    expect(within(row("invoicer")).getAllByText(/^[a-z]+:/)).toHaveLength(6);
    expect(more.textContent).toBe("Show less");
    expect(more.getAttribute("aria-expanded")).toBe("true");
  });

  it("asks before revoking, with focus on Cancel, and Esc goes back", async () => {
    const user = userEvent.setup();
    await withTokens(invoicer, notes, shop);
    const revoke = within(row("notes")).getByRole("button", {
      name: /^Revoke/,
    });
    await user.click(revoke);

    const confirm = screen.getByText(/^Revoke notes's token/).closest("tr");
    expect(confirm?.previousElementSibling).toBe(row("notes"));
    expect(confirm?.textContent).toContain(
      "The app can't reach the hub with it from its next request. To reconnect, pair the app again.",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" }),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(document.activeElement).toBe(revoke);
    expect(hub.requests.some((r) => r.startsWith("DELETE"))).toBe(false);

    await user.click(revoke);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(revoke);
  });

  it("revokes, keeps the row as revoked and moves focus to the next row", async () => {
    const user = userEvent.setup();
    const { queryClient } = await withTokens(invoicer, notes, shop);
    await user.click(
      within(row("notes")).getByRole("button", { name: /^Revoke/ }),
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));

    await waitFor(() => {
      expect(within(row("notes")).getByText("Revoked just now")).toBeTruthy();
    });
    expect(hub.requests).toContain(`DELETE /api/v1/tokens/${notes.id}`);
    expect(within(row("notes")).queryByRole("button")).toBeNull();
    expect(within(row("notes")).getByText("notes").className).toContain(
      "line-through",
    );
    expect(document.activeElement).toBe(
      within(row("shop")).getByRole("button", { name: /^Revoke/ }),
    );
    expect(status()).toBe("Token for notes revoked.");
    expect(screen.getByText("2 active")).toBeTruthy();

    // The stream's refetch drops it from the list; the row stays.
    await act(() =>
      queryClient.invalidateQueries({ queryKey: queryKeys.tokens }),
    );
    expect(within(row("notes")).getByText("Revoked just now")).toBeTruthy();
    expect(screen.getByText("2 active")).toBeTruthy();
  });

  it("moves focus to the previous row, then to Create pairing code", async () => {
    const user = userEvent.setup();
    await withTokens(notes, shop);
    for (const [app, next] of [
      [
        "shop",
        () => within(row("notes")).getByRole("button", { name: /^Revoke/ }),
      ],
      ["notes", createButton],
    ] as const) {
      await user.click(
        within(row(app)).getByRole("button", { name: /^Revoke/ }),
      );
      await user.click(screen.getByRole("button", { name: "Revoke token" }));
      await waitFor(() => {
        expect(document.activeElement).toBe(next());
      });
    }
  });

  it("keeps the row open when revoking fails, and Revoke token tries again", async () => {
    const user = userEvent.setup();
    await withTokens(notes);
    hub.revokeAnswer = new TypeError("Failed to fetch");
    await user.click(
      within(row("notes")).getByRole("button", { name: /^Revoke/ }),
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    const alert = await screen.findByText(
      "Couldn't reach the hub. The token still works.",
    );
    expect(alert.getAttribute("role")).toBe("alert");

    hub.revokeAnswer = problem(500, "internal", "The database is locked.");
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    expect(
      await screen.findByText(
        "Couldn't revoke: The database is locked. The token still works.",
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await waitFor(() => {
      expect(within(row("notes")).getByText("Revoked just now")).toBeTruthy();
    });
  });

  it("says Revoking… and ignores clicks while the request is out", async () => {
    const user = userEvent.setup();
    await withTokens(notes);
    hub.revokeAnswer = "never";
    await user.click(
      within(row("notes")).getByRole("button", { name: /^Revoke/ }),
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    const pending = screen.getByRole("button", { name: "Revoking…" });
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    await user.click(pending);
    await user.keyboard("{Escape}");
    expect(hub.requests.filter((r) => r.startsWith("DELETE"))).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("closes and refetches when another tab revoked the token first", async () => {
    const user = userEvent.setup();
    await withTokens(notes, shop);
    hub.revokeAnswer = problem(
      404,
      "token_not_found",
      "No app token has the id.",
    );
    hub.tokens = [shop];
    await user.click(
      within(row("notes")).getByRole("button", { name: /^Revoke/ }),
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await waitFor(() => {
      expect(within(table()).queryByText("notes")).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(status()).toBe("That token is no longer active.");
    expect(screen.getByText("1 active")).toBeTruthy();
  });

  it("says when no app is paired", async () => {
    await open();
    expect(await screen.findByText("No apps paired yet")).toBeTruthy();
    expect(screen.getByText("0 active")).toBeTruthy();
  });

  it("shows an error with Retry, which refetches", async () => {
    const user = userEvent.setup();
    hub.tokensAnswer = problem(500, "internal", "The database can't be read.");
    await open();
    // A 5xx is retried once, a second later.
    expect(
      await screen.findByText(
        "Couldn't load app tokens.",
        {},
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(screen.getByText("The database can't be read.")).toBeTruthy();
    expect(screen.queryByText(/active$/)).toBeNull();

    hub.tokensAnswer = undefined;
    hub.tokens = [notes];
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await within(table()).findByText("notes")).toBeTruthy();
  });

  it("says the hub could not be reached when the request fails", async () => {
    hub.tokensAnswer = new TypeError("Failed to fetch");
    await open();
    expect(
      await screen.findByText(
        "The hub could not be reached.",
        {},
        { timeout: 3000 },
      ),
    ).toBeTruthy();
  });

  it("shows loading rows only after 200 ms", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    hub.tokensAnswer = "never";
    await open();
    expect(table().getAttribute("aria-busy")).toBe("true");
    const bodyRows = () =>
      table().querySelectorAll("tbody tr[aria-hidden=true]").length;
    expect(bodyRows()).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(bodyRows()).toBe(3);
    expect(screen.queryByText(/active$/)).toBeNull();
  });

  it("truncates a long app id and keeps it whole in the DOM", async () => {
    const long = "field-notes-for-the-quarterly-planning";
    await withTokens(token(long));
    const name = within(table()).getByText(long);
    expect(name.className).toContain("truncate");
    expect(name.getAttribute("title")).toBe(long);
  });
});

describe("a 401 from a write", () => {
  // The shell's connection signs out on a mutation's 401 (connectToHub,
  // test/live.test.tsx). The fake connection here does the same, so this
  // checks that both writes fail through the mutation cache and that the
  // page gives way to the sign-in panel.
  const openSigningOut = async () => {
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
    return rendered;
  };

  it("on Create pairing code shows the sign-in panel", async () => {
    const user = userEvent.setup();
    hub.createAnswer = problem(401, "unauthenticated", "Sign in again.");
    await openSigningOut();
    await user.click(createButton());
    await screen.findByLabelText("Token");
    expect(screen.queryByRole("region", { name: "Pair a new app" })).toBeNull();
  });

  it("on Revoke token shows the sign-in panel", async () => {
    const user = userEvent.setup();
    hub.tokens = [token("invoicer")];
    hub.revokeAnswer = problem(401, "unauthenticated", "Sign in again.");
    await openSigningOut();
    await user.click(
      await screen.findByRole("button", { name: /^Revoke token for/ }),
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await screen.findByLabelText("Token");
    expect(screen.queryByRole("table", { name: "App tokens" })).toBeNull();
  });
});
