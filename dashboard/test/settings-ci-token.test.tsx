// Settings › Pairing and tokens: Create CI token (BORG-482 spec §1–§5), on
// the whole dashboard with a fake hub API.
import type { App } from "@koopla/spec/types";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { ciToken, FakeHubApi, problem, token } from "./hub-api.js";
import { app, renderDashboard } from "./render.js";

let hub: FakeHubApi;

beforeEach(() => {
  hub = new FakeHubApi();
  hub.apps = ["budget", "invoicer", "notes"];
  hub.tokens = [token("budget", {}, 1), token("notes", {}, 2)];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const SECRET = ciToken("budget", 0x55f3).secret;

const open = (apps: App[] | Error | "loading" = hub.apps.map((a) => app(a))) =>
  renderDashboard({ path: "/settings/pairing", api: hub.handle, apps });

const status = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
const table = () => screen.getByRole("table", { name: "App tokens" });
const ciButton = () => screen.getByRole("button", { name: "Create CI token" });
const panel = () => screen.getByRole("region", { name: /CI token/ });
const select = () => within(panel()).getByRole("combobox", { name: "App" });
const createToken = () =>
  within(panel()).getByRole("button", { name: /^(Create token|Creating…)$/ });
const alertLine = () =>
  within(panel())
    .getAllByRole("alert")
    .map((a) => a.textContent)
    .join("");

async function openPanel(user: ReturnType<typeof userEvent.setup>) {
  await within(table()).findByText("budget");
  await user.click(ciButton());
  return panel();
}

async function createFor(user: ReturnType<typeof userEvent.setup>, id: string) {
  await openPanel(user);
  await user.selectOptions(select(), id);
  await user.click(createToken());
  await within(panel()).findByRole("heading", { name: /created$/ });
}

const row = (prefix: string) => {
  const tr = within(table()).getByText(prefix).closest("tr");
  if (!tr) throw new Error(`no row for ${prefix}`);
  return tr;
};

describe("the header button", () => {
  it("sits in the App tokens header and opens the panel above the table", async () => {
    const user = userEvent.setup();
    await open();
    await within(table()).findByText("budget");
    const button = ciButton();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe("ci-token-panel");
    expect(button.closest("div")?.textContent).toContain("2 active");

    await user.click(button);
    const region = panel();
    expect(region.id).toBe("ci-token-panel");
    expect(within(region).getByRole("heading", { level: 3 }).textContent).toBe(
      "New CI token",
    );
    expect(
      region.compareDocumentPosition(table()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Gone while the panel is open.
    expect(
      screen.queryByRole("button", { name: "Create CI token" }),
    ).toBeNull();
    // The pairing card is untouched.
    expect(
      screen.getByRole("button", { name: "Create pairing code" }),
    ).toBeTruthy();
  });
});

describe("choosing an app", () => {
  it("lists every app by id, nothing chosen, and focuses the select", async () => {
    const user = userEvent.setup();
    await open();
    await openPanel(user);
    expect(document.activeElement).toBe(select());
    expect(
      within(select())
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose an app", "budget", "invoicer", "notes"]);
    expect((select() as HTMLSelectElement).value).toBe("");
  });

  it("explains, and sends nothing, when no app is chosen", async () => {
    const user = userEvent.setup();
    await open();
    await openPanel(user);
    await user.click(createToken());
    expect(alertLine()).toBe("Choose an app first.");
    expect(select().getAttribute("aria-invalid")).toBe("true");
    const described = select().getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe(
      "Choose an app first.",
    );
    expect(document.activeElement).toBe(select());
    expect(createToken().hasAttribute("disabled")).toBe(false);
    expect(hub.tokenRequests).toEqual([]);

    await user.selectOptions(select(), "notes");
    expect(alertLine()).toBe("");
    expect(select().getAttribute("aria-invalid")).toBeNull();
  });

  it("Cancel and Esc close it and focus Create CI token", async () => {
    const user = userEvent.setup();
    await open();
    await openPanel(user);
    await user.click(within(panel()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: /CI token/ })).toBeNull();
    expect(document.activeElement).toBe(ciButton());

    await user.click(ciButton());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: /CI token/ })).toBeNull();
    expect(document.activeElement).toBe(ciButton());
  });

  it("says Creating… and ignores Cancel, Esc and clicks until the hub answers", async () => {
    const user = userEvent.setup();
    hub.createTokenAnswer = "never";
    await open();
    await openPanel(user);
    await user.selectOptions(select(), "budget");
    await user.click(createToken());
    expect(createToken().textContent).toBe("Creating…");
    expect(createToken().getAttribute("aria-disabled")).toBe("true");
    expect(createToken().className).toContain("aria-disabled:cursor-progress");
    expect(select().getAttribute("aria-disabled")).toBe("true");
    const cancel = within(panel()).getByRole("button", { name: "Cancel" });
    expect(cancel.getAttribute("aria-disabled")).toBe("true");

    await user.click(createToken());
    await user.click(cancel);
    await user.keyboard("{Escape}");
    expect(panel()).toBeTruthy();
    expect(hub.tokenRequests).toEqual([{ kind: "ci", app: "budget" }]);
  });
});

describe("the created token", () => {
  it("shows the secret once, focuses the heading and lists the row at once", async () => {
    const user = userEvent.setup();
    await open();
    await createFor(user, "budget");

    const heading = within(panel()).getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe("✓ CI token for budget created");
    expect(document.activeElement).toBe(heading);
    expect(within(panel()).getByText(SECRET).tagName).toBe("CODE");
    expect(SECRET).toMatch(/^kpl_ci_[0-9a-f]{64}$/);

    const copy = within(panel()).getByRole("button", { name: "Copy secret" });
    const note = document.getElementById(
      copy.getAttribute("aria-describedby") ?? "",
    );
    expect(note?.textContent).toBe(
      "Copy the secret now. It's shown only this once: when you close this, the hub can't show it again.",
    );
    await user.tab();
    expect(document.activeElement).toBe(copy);

    const link = within(panel()).getByRole("link", {
      name: "Set up koopla test in CI (opens in a new tab)",
    });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("href")).toBe(
      "https://github.com/koopla-dev/koopla/tree/main/cli#contract-tests-in-ci",
    );

    const ci = row("kpl_ci_55f3…");
    expect(within(ci).getByText("budget")).toBeTruthy();
    expect(within(ci).getByText("contracts:check")).toBeTruthy();
    expect(within(ci).getByText("Never")).toBeTruthy();
    expect(screen.getByText("3 active")).toBeTruthy();
  });

  it("never puts the secret in a cache, a URL or storage", async () => {
    const user = userEvent.setup();
    const { queryClient, router } = await open();
    await createFor(user, "budget");
    const queries = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state),
    );
    const mutations = JSON.stringify(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state),
    );
    const stored = [localStorage, sessionStorage]
      .flatMap((s) => Object.keys(s).map((k) => `${k}=${s.getItem(k) ?? ""}`))
      .join(" ");
    expect(queries).toContain("kpl_ci_55f3");
    expect(queries).not.toContain(SECRET);
    expect(mutations).not.toContain(SECRET);
    expect(stored).not.toContain(SECRET);
    expect(router.state.location.href).not.toContain(SECRET);

    // Leaving the page drops it.
    await act(() => router.navigate({ to: "/apps" }));
    await act(() => router.navigate({ to: "/settings/pairing" }));
    await within(table()).findByText("kpl_ci_55f3…");
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(ciButton()).toBeTruthy();
  });

  it("ignores Esc while the secret shows; Done closes and focuses the button", async () => {
    const user = userEvent.setup();
    await open();
    await createFor(user, "budget");
    await user.keyboard("{Escape}");
    expect(within(panel()).getByText(SECRET)).toBeTruthy();
    await user.tab();
    await user.keyboard("{Escape}");
    expect(within(panel()).getByText(SECRET)).toBeTruthy();

    await user.click(within(panel()).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: /CI token/ })).toBeNull();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(document.activeElement).toBe(ciButton());
  });

  it("copies the secret and confirms it", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    await open();
    await createFor(user, "budget");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    await user.click(
      within(panel()).getByRole("button", { name: "Copy secret" }),
    );
    expect(writeText).toHaveBeenLastCalledWith(SECRET);
    await waitFor(() => {
      expect(status()).toBe("Secret copied");
    });
  });

  it("selects the secret when the clipboard isn't there", async () => {
    const user = userEvent.setup();
    await open();
    await createFor(user, "budget");
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    await user.click(
      within(panel()).getByRole("button", { name: "Copy secret" }),
    );
    await waitFor(() => {
      expect(alertLine()).toMatch(
        /^Copy didn't work\. The secret is selected: press (⌘C|Ctrl\+C)\.$/,
      );
    });
    expect(window.getSelection()?.toString()).toBe(SECRET);
  });

  it("says the secret no longer works when its row is revoked before Done", async () => {
    const user = userEvent.setup();
    await open();
    await createFor(user, "budget");
    await user.click(
      within(row("kpl_ci_55f3…")).getByRole("button", { name: /^Revoke/ }),
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await within(panel()).findByText(
      "This token was revoked. Its secret no longer works.",
    );
    expect(within(panel()).queryByText(SECRET)).toBeNull();
    expect(within(panel()).getByRole("button", { name: "Done" })).toBeTruthy();
  });
});

describe("errors", () => {
  it("404: the app is gone, the choice resets and the apps refetch", async () => {
    const user = userEvent.setup();
    hub.apps = ["invoicer", "notes"];
    const { fetch } = await open([app("budget"), app("notes")]);
    await openPanel(user);
    await user.selectOptions(select(), "budget");
    await user.click(createToken());
    await waitFor(() => {
      expect(alertLine()).toBe(
        "budget isn't on the hub any more. Choose another app.",
      );
    });
    expect((select() as HTMLSelectElement).value).toBe("");
    expect(fetch.mock.calls.some(([url]) => url === "/api/v1/apps")).toBe(true);
    expect(document.activeElement).toBe(createToken());
  });

  it("a network failure says try again, keeps the choice and refetches the tokens", async () => {
    const user = userEvent.setup();
    hub.createTokenAnswer = new TypeError("Failed to fetch");
    await open();
    await openPanel(user);
    await user.selectOptions(select(), "notes");
    const lists = hub.requests.filter((r) => r === "GET /api/v1/tokens").length;
    await user.click(createToken());
    await waitFor(() => {
      expect(alertLine()).toBe("Couldn't reach the hub. Try again.");
    });
    expect((select() as HTMLSelectElement).value).toBe("notes");
    await waitFor(() => {
      expect(
        hub.requests.filter((r) => r === "GET /api/v1/tokens").length,
      ).toBeGreaterThan(lists);
    });
    expect(createToken().textContent).toBe("Create token");
  });

  it("another error gives the hub's message, once", async () => {
    const user = userEvent.setup();
    hub.createTokenAnswer = problem(500, "internal", "The database is locked.");
    await open();
    await openPanel(user);
    await user.selectOptions(select(), "notes");
    await user.click(createToken());
    await waitFor(() => {
      expect(alertLine()).toBe(
        "Couldn't create the token: The database is locked.",
      );
    });
  });

  it("a broken answer is an error too", async () => {
    const user = userEvent.setup();
    hub.createTokenAnswer = Response.json({}, { status: 201 });
    await open();
    await openPanel(user);
    await user.selectOptions(select(), "notes");
    await user.click(createToken());
    await waitFor(() => {
      expect(alertLine()).toBe(
        "Couldn't create the token: The hub's answer has no token in it.",
      );
    });
  });

  it("a 401 shows the sign-in panel", async () => {
    const user = userEvent.setup();
    hub.createTokenAnswer = problem(401, "unauthenticated", "Sign in again.");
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
    await user.selectOptions(select(), "notes");
    await user.click(createToken());
    await screen.findByLabelText("Operator token");
  });
});

describe("the apps the select needs", () => {
  it("while loading: an empty select, then Loading apps… after 200 ms", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await open("loading");
    await openPanel(user);
    expect(document.activeElement).toBe(
      within(panel()).getByRole("heading", { name: "New CI token" }),
    );
    expect(select().getAttribute("aria-busy")).toBe("true");
    expect(createToken().getAttribute("aria-disabled")).toBe("true");
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(
      within(select())
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Loading apps…"]);
    await user.click(createToken());
    expect(hub.tokenRequests).toEqual([]);
  });

  it("when they fail: the error with Retry and Cancel", async () => {
    const user = userEvent.setup();
    await open(new Error("down"));
    await openPanel(user);
    expect(
      await within(panel()).findByText(
        "Couldn't load the apps.",
        {},
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(within(panel()).queryByRole("combobox")).toBeNull();
    expect(within(panel()).getByRole("button", { name: "Retry" })).toBeTruthy();
    await user.click(within(panel()).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(ciButton());
  });

  it("with no apps: says to pair one first, and focuses the heading", async () => {
    const user = userEvent.setup();
    await open([]);
    await openPanel(user);
    expect(
      within(panel()).getByText(
        "No apps yet. Pair an app first: a CI token checks one paired app's contract.",
      ),
    ).toBeTruthy();
    expect(within(panel()).queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(
      within(panel()).getByRole("heading", { name: "New CI token" }),
    );
  });
});

describe("a CI token in the table", () => {
  const ci = ciToken("budget").token;

  it("is an ordinary row whose words say CI", async () => {
    const user = userEvent.setup();
    hub.tokens = [token("budget", {}, 1), ci];
    await open();
    await within(table()).findByText("kpl_ci_55f1…");
    const revoke = within(row("kpl_ci_55f1…")).getByRole("button", {
      name: "Revoke CI token for budget (kpl_ci_55f1…)",
    });
    expect(
      within(row("kpl_ci_55f1…")).getByText("contracts:check"),
    ).toBeTruthy();
    expect(
      within(row("kpl_live_0001…")).getByRole("button", {
        name: "Revoke token for budget (kpl_live_0001…)",
      }),
    ).toBeTruthy();

    await user.click(revoke);
    const confirm = screen.getByText(/^Revoke budget's CI token/).closest("tr");
    expect(confirm?.textContent).toContain(
      "Revoke budget's CI token kpl_ci_55f1…?",
    );
    expect(confirm?.textContent).toContain(
      "koopla test can't check with it from its next run. The app itself keeps working.",
    );
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await waitFor(() => {
      expect(status()).toBe("CI token for budget revoked.");
    });
  });
});
