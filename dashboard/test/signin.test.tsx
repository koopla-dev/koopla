// Sign-in and the signed-out state (BORG-445 sign-in spec): the panel in
// place of the page, its errors, the hub card, the notice after a session
// ends, focus, the title and the palette.
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app, hub, renderDashboard, signedOut } from "./render.js";

Element.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TOKEN = `kpl_op_${"0123456789abcdef".repeat(4)}`;
const MEMBER_TOKEN = `kpl_mem_${"0123456789abcdef".repeat(4)}`;
const HELP =
  "Your invite showed your token once. On a hub without members, use the operator token koopla-hub printed when it first started.";
const MALFORMED =
  "That isn't a sign-in token. Yours starts with kpl_mem_, the operator's with kpl_op_, then 64 letters and digits.";

const input = () => screen.getByLabelText("Token");
const signInButton = () => screen.getByRole("button", { name: "Sign in" });
/** The error line: the banner keeps an empty alert region of its own. */
const errorLine = () =>
  within(screen.getByRole("form", { name: "Sign in" })).getByRole("alert");
const queryErrorLine = () =>
  within(screen.getByRole("form", { name: "Sign in" })).queryByRole("alert");
const card = () => screen.getByRole("group", { name: /^(Hub|hub\.local),/ });

const problem = (status: number, code: string) => () =>
  Promise.resolve(
    new Response(JSON.stringify({ title: "x", status, code }), {
      status,
      headers: { "Content-Type": "application/problem+json" },
    }),
  );

/** Signs out a page that was signed in, as a 401 does. */
const endSession = { phase: "signedOut" as const, sessionEnded: true };

describe("a fresh browser", () => {
  it("shows the panel in place of the page, at the same URL", async () => {
    const { router } = await renderDashboard({
      path: "/apps?q=shop",
      status: signedOut,
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Sign in",
    );
    expect(
      screen.getByText("Paste your token to open this hub's dashboard."),
    ).toBeTruthy();
    expect(screen.getByRole("form", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByText("Apps for hub.local.")).toBeNull();
    expect(router.state.location.href).toBe("/apps?q=shop");
  });

  it("says Signed out on the hub card, never Offline", async () => {
    await renderDashboard({ status: signedOut });
    expect(card().getAttribute("aria-label")).toBe("Hub, signed out");
    expect(within(card()).getByText("Signed out")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Offline|Error/);
    // No banner, no notice: a first visit is not an ending.
    expect(
      screen.getAllByRole("status").every((s) => s.textContent === ""),
    ).toBe(true);
  });

  it("puts focus in the token field", async () => {
    await renderDashboard({ status: signedOut });
    expect(document.activeElement).toBe(input());
  });

  it("titles the document Sign in", async () => {
    await renderDashboard({ path: "/rules", status: signedOut });
    expect(document.title).toBe("Sign in · Koopla");
  });

  it("keeps the nav, with every page on the panel and no counts", async () => {
    const user = userEvent.setup();
    const { fetch } = await renderDashboard({
      status: signedOut,
      apps: [app("invoicer")],
    });
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Apps" })).toBeTruthy();
    await user.click(within(nav).getByRole("link", { name: "Rules" }));
    expect(
      within(nav)
        .getByRole("link", { name: "Rules" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Sign in",
    );
    // Nothing asks the hub for data it would refuse.
    expect(fetch).not.toHaveBeenCalledWith("/api/v1/apps", expect.anything());
  });

  it("shows nothing in main until the first attempt settles", async () => {
    const { live } = await renderDashboard({
      status: { phase: "connecting", hub: undefined, settled: false },
    });
    const main = await screen.findByRole("main");
    expect(within(main).queryByRole("heading")).toBeNull();
    expect(card().getAttribute("aria-label")).toBe("Hub, connecting");
    live.set(signedOut);
    live.set({ settled: true });
    expect(
      await within(main).findByRole("heading", { level: 1, name: "Sign in" }),
    ).toBeTruthy();
  });
});

describe("the panel", () => {
  it("has a masked field with its help line, and Show and Hide", async () => {
    const user = userEvent.setup();
    await renderDashboard({ status: signedOut });
    const field = input() as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.name).toBe("token");
    expect(field.autocomplete).toBe("current-password");
    expect(field.getAttribute("spellcheck")).toBe("false");
    expect(field.placeholder).toBe("kpl_mem_…");
    expect(field.getAttribute("aria-describedby")).toBe(
      screen.getByText(HELP).id,
    );

    const show = screen.getByRole("button", { name: "Show token" });
    expect(show.textContent).toBe("Show");
    await user.click(show);
    expect(field.type).toBe("text");
    const hide = screen.getByRole("button", { name: "Hide token" });
    expect(hide.textContent).toBe("Hide");
    expect(document.activeElement).toBe(hide);
    await user.click(hide);
    expect(field.type).toBe("password");
  });

  it("tabs through the field, Show, then Sign in", async () => {
    const user = userEvent.setup();
    await renderDashboard({ status: signedOut });
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show token" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(signInButton());
  });

  it("says how to get a new token", async () => {
    await renderDashboard({ status: signedOut });
    const note = screen.getByText(/^Lost your token\?/);
    expect(note.textContent).toBe(
      "Lost your token? Ask an owner of this hub for a new sign-in link. Lost the operator token? Run koopla-hub --reset-operator-token on the hub's machine, with the same --db the hub uses.",
    );
    expect(
      [...note.querySelectorAll("code")].map((c) => c.textContent),
    ).toEqual(["koopla-hub --reset-operator-token", "--db"]);
  });
});

describe("errors", () => {
  it.each([
    ["", "Paste your token first."],
    ["   \n", "Paste your token first."],
    [
      `kpl_live_${"a".repeat(64)}`,
      "That's an app token. Sign in with your own token, which starts with kpl_mem_.",
    ],
    [
      `kpl_inv_${"a".repeat(64)}`,
      "That's an invite, not a token. Open the invite link to join the hub.",
    ],
    ["KPL-7Q4-M2X", MALFORMED],
    [`kpl_op_${"A".repeat(64)}`, MALFORMED],
    [`kpl_mem_${"0".repeat(63)}`, MALFORMED],
    [`kpl_mem_${"0".repeat(64)}0`, MALFORMED],
  ])("refuses %j without asking the hub", async (pasted, text) => {
    const user = userEvent.setup();
    const session = vi.fn(() => Promise.resolve(new Response(null)));
    await renderDashboard({ status: signedOut, session });
    if (pasted !== "") {
      await user.click(input());
      await user.paste(pasted);
    }
    await user.click(signInButton());
    expect(errorLine().textContent).toBe(text);
    expect(session).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a 401",
      problem(401, "unauthenticated"),
      "The hub didn't accept this token. If an owner reset your sign-in, open the new link they sent you.",
    ],
    [
      "a cross-origin 403",
      problem(403, "cross_origin"),
      "The hub only accepts sign-in from its own address. Open the dashboard at the address koopla-hub serves, then try again.",
    ],
    [
      "another 403",
      problem(403, "forbidden"),
      "The hub couldn't sign you in (error 403). Try again in a moment.",
    ],
    [
      "a 500",
      problem(500, "internal"),
      "The hub couldn't sign you in (error 500). Try again in a moment.",
    ],
    [
      "no answer",
      () => Promise.reject(new TypeError("Failed to fetch")),
      "Couldn't reach the hub. Check that koopla-hub is still running, then try again.",
    ],
  ])("says what to do after %s", async (_, session, text) => {
    const user = userEvent.setup();
    const { live } = await renderDashboard({ status: signedOut, session });
    await user.click(input());
    await user.paste(TOKEN);
    await user.click(signInButton());
    const alert = await within(
      screen.getByRole("form", { name: "Sign in" }),
    ).findByRole("alert");
    expect(alert.textContent).toBe(text);
    expect(live.signedIn).not.toHaveBeenCalled();
    // The field keeps its value, is invalid, and is described by the error.
    const field = input() as HTMLInputElement;
    expect(field.value).toBe(TOKEN);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const help = screen.getByText(HELP);
    expect(field.getAttribute("aria-describedby")).toBe(
      `${alert.id} ${help.id}`,
    );
    expect(document.activeElement).toBe(field);
    expect(signInButton()).toBeTruthy();
  });

  it("clears as soon as the value changes", async () => {
    const user = userEvent.setup();
    await renderDashboard({ status: signedOut });
    await user.click(signInButton());
    expect(errorLine()).toBeTruthy();
    await user.type(input(), "k");
    expect(queryErrorLine()).toBeNull();
    expect(input().getAttribute("aria-invalid")).toBeNull();
  });

  it("checks only on submit, never while typing", async () => {
    const user = userEvent.setup();
    await renderDashboard({ status: signedOut });
    await user.type(input(), "nope");
    expect(queryErrorLine()).toBeNull();
  });
});

describe("signing in", () => {
  it("sends the trimmed token once, and shows it is under way", async () => {
    const user = userEvent.setup();
    const session = vi.fn(() => new Promise<Response>(() => undefined));
    const { fetch } = await renderDashboard({ status: signedOut, session });
    await user.click(input());
    await user.paste(`  ${TOKEN}\n`);
    await user.keyboard("{Enter}");

    expect(session).toHaveBeenCalledOnce();
    const init = fetch.mock.calls.find(
      ([url]) => url === "/api/v1/session",
    )?.[1];
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
    const busy = screen.getByRole("button", { name: "Signing in…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect((input() as HTMLInputElement).readOnly).toBe(true);
    expect(document.activeElement).toBe(input());
    expect(
      screen.getByRole("form", { name: "Sign in" }).getAttribute("aria-busy"),
    ).toBe("true");
    await user.keyboard("{Enter}");
    expect(session).toHaveBeenCalledOnce();
  });

  it("sends a member token as it sends the operator's", async () => {
    const user = userEvent.setup();
    const session = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    const { fetch, live } = await renderDashboard({
      status: signedOut,
      session,
    });
    await user.click(input());
    await user.paste(MEMBER_TOKEN);
    await user.click(signInButton());
    await screen.findByRole("heading", { level: 1, name: "Overview" });
    const init = fetch.mock.calls.find(
      ([url]) => url === "/api/v1/session",
    )?.[1];
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${MEMBER_TOKEN}`,
    );
    expect(live.signedIn).toHaveBeenCalledOnce();
  });

  it("opens the page at the URL and moves focus to its h1", async () => {
    const user = userEvent.setup();
    const { live } = await renderDashboard({
      path: "/rules",
      status: signedOut,
      session: () => Promise.resolve(new Response(null, { status: 204 })),
    });
    await user.click(input());
    await user.paste(TOKEN);
    await user.click(signInButton());

    const h1 = await screen.findByRole("heading", { level: 1, name: "Rules" });
    expect(live.signedIn).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(h1);
    expect(screen.queryByLabelText("Token")).toBeNull();
    expect(card().getAttribute("aria-label")).toBe("Hub, connecting");
    // No "Back online": that is only for a drop.
    expect(screen.queryByText("Back online.")).toBeNull();
  });

  it("rechecks the stream when the tab becomes visible again", async () => {
    const { live } = await renderDashboard({ status: signedOut });
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(live.recheck).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(live.recheck).toHaveBeenCalledOnce();
    visibility.mockRestore();
  });
});

describe("when a session ends", () => {
  it("shows the notice above the panel and announces it politely", async () => {
    const { live } = await renderDashboard();
    live.set(endSession);
    const notice = screen.getByText("Signed out of hub.local.");
    expect(
      screen.getByText(
        /Your session ended, or your sign-in was reset or removed\. Sign in to pick up where you left off\./,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Signed out of hub.local", {
        selector: "[role=status]",
      }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("alert").every((a) => a.textContent === ""),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(
      notice.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(card().getAttribute("aria-label")).toBe("hub.local, signed out");
    expect(document.title).toBe("Sign in · hub.local · Koopla");
  });

  it("moves focus from main to the Sign in h1", async () => {
    const user = userEvent.setup();
    const { live } = await renderDashboard({ path: "/rules" });
    await user.click(screen.getByRole("link", { name: "Overview" }));
    const h1 = await screen.findByRole("heading", { name: "Overview" });
    expect(document.activeElement).toBe(h1);
    live.set(endSession);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Sign in" }),
    );
  });

  it("leaves focus where it was outside main", async () => {
    const { live } = await renderDashboard();
    const rules = screen.getByRole("link", { name: "Rules" });
    rules.focus();
    live.set(endSession);
    expect(document.activeElement).toBe(rules);
    expect(document.activeElement).not.toBe(input());
  });

  it("hides the notice once signed in again", async () => {
    const user = userEvent.setup();
    const { live } = await renderDashboard({
      session: () => Promise.resolve(new Response(null, { status: 204 })),
    });
    live.set(endSession);
    await user.click(input());
    await user.paste(TOKEN);
    await user.click(signInButton());
    await screen.findByRole("heading", { level: 1, name: "Overview" });
    expect(screen.queryByText("Signed out of hub.local.")).toBeNull();
  });
});

describe("the palette while signed out", () => {
  it("keeps Pages and Theme, with one row in place of apps and rules", async () => {
    const user = userEvent.setup();
    await renderDashboard({ status: signedOut, apps: [app("invoicer")] });
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Sign in to search apps and rules."),
    ).toBeTruthy();
    expect(within(dialog).queryByText("invoicer")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      within(dialog).getByRole("option", { name: "Overview" }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("option", { name: "Use dark theme" }),
    ).toBeTruthy();
  });
});

it("the hub card keeps the last name it heard", async () => {
  const { live } = await renderDashboard({ status: { hub } });
  live.set(endSession);
  expect(within(card()).getByText("hub.local")).toBeTruthy();
});
