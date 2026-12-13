// The public /invite page (design/specs/dashboard-settings.md §5): outside
// the shell and the sign-in gate, with the invite's secret in the URL's
// fragment, taken out before anything requests or renders, and the member
// token shown once.
import type { InviteAccepted, Member } from "@koopla/spec/types";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetInvite,
  takeInviteLink,
  watchInviteLink,
} from "../src/live/inviteLink.js";
import { startDashboard } from "../src/start.js";
import { renderDashboard, signedOut } from "./render.js";

Element.prototype.scrollIntoView = vi.fn();

const SECRET = `kpl_inv_${"0123456789abcdef".repeat(4)}`;
const TOKEN = `kpl_mem_${"fedcba9876543210".repeat(4)}`;

const member = (name: string, role: Member["role"] = "viewer"): Member => ({
  id: "mem_0123456789abcdef",
  email: "jonas@acme.io",
  name,
  role,
  joinedAt: "2026-12-13T10:00:00.000Z",
  removedAt: null,
});

const accepted = (
  name = "Jonas B.",
  role: Member["role"] = "viewer",
): InviteAccepted => ({ secret: TOKEN, member: member(name, role) });

const json = (status: number, body: unknown, problem = false) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": problem
          ? "application/problem+json"
          : "application/json",
      },
    }),
  );
const problem = (
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
) => json(status, { title: "x", status, code, ...extra }, true);

interface Sent {
  url: string;
  method: string | undefined;
  authorization: string | null;
  body: unknown;
}

/** A hub that answers the one call the page makes. */
function hub(answer: () => Promise<Response> = () => json(201, accepted())) {
  const sent: Sent[] = [];
  const api = (url: string, init?: RequestInit): Promise<Response> => {
    sent.push({
      url,
      method: init?.method,
      authorization: new Headers(init?.headers).get("Authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return answer();
  };
  return { api, sent };
}

/** Opens the link as a browser would, then renders the dashboard there. */
async function visit(
  hash: string | undefined = `#${SECRET}`,
  answer?: () => Promise<Response>,
  status = {},
) {
  window.history.replaceState(null, "", `/invite${hash}`);
  takeInviteLink(window.location, window.history);
  const fake = hub(answer);
  const view = await renderDashboard({
    path: "/invite",
    api: fake.api,
    status,
  });
  return { ...view, ...fake };
}

const heading = () => screen.getByRole("heading", { level: 1 });
const nameField = () => screen.getByLabelText("Your name");
const joinButton = () => screen.getByRole("button", { name: /^Join|Joining/ });
const main = () => screen.getByRole("main");
const texts = () => [...main().querySelectorAll("p")].map((p) => p.textContent);

beforeEach(() => {
  forgetInvite();
});

afterEach(() => {
  cleanup();
  forgetInvite();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("a link pasted into the open page (spec §5.1)", () => {
  it("takes the new fragment out of the address bar and shows the form", async () => {
    await visit("");
    expect(heading().textContent).toBe("This invite link is incomplete");
    const stop = watchInviteLink(window);
    window.history.replaceState(null, "", `/invite#${SECRET}`);
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    stop();
    await waitFor(() => {
      expect(heading().textContent).toBe("You're invited to a Koopla hub");
    });
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain("kpl_inv_");
  });
});

describe("joining (spec §5.2)", () => {
  it("says what Koopla is and asks for a name, with focus in the field", async () => {
    await visit();
    expect(heading().textContent).toBe("You're invited to a Koopla hub");
    expect(texts()[0]).toBe(
      "Koopla connects apps by rules kept in git. Join to see this hub's apps, rules and events.",
    );
    expect(document.title).toBe("Join a hub · Koopla");
    const field = nameField() as HTMLInputElement;
    expect(field.maxLength).toBe(80);
    expect(field.autocomplete).toBe("name");
    expect(field.getAttribute("aria-describedby")).toBe(
      screen.getByText(
        "Shown to the other people on this hub. You can leave it empty.",
      ).id,
    );
    expect(document.activeElement).toBe(field);
    expect(joinButton().textContent).toBe("Join the hub");
  });

  it("uses the heading's type: 24px, semibold", async () => {
    await visit();
    expect(heading().className).toContain("text-24");
    expect(heading().className).toContain("font-semibold");
    expect(heading().className).toContain("tracking--25");
  });

  it("has a header with the logo, one main, and no shell", async () => {
    const { live } = await visit();
    expect(screen.getByRole("banner").textContent).toBe("koopla");
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(live.start).not.toHaveBeenCalled();
  });

  it("shows even when signed out, without the sign-in panel", async () => {
    await visit(undefined, undefined, signedOut);
    expect(heading().textContent).toBe("You're invited to a Koopla hub");
    expect(screen.queryByLabelText("Token")).toBeNull();
  });

  it("tabs from the name to Join", async () => {
    const user = userEvent.setup();
    await visit();
    expect(document.activeElement).toBe(nameField());
    await user.tab();
    expect(document.activeElement).toBe(joinButton());
  });

  it("makes no API request on load", async () => {
    const { fetch, sent } = await visit();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetch).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("sends the trimmed name with the secret as the bearer", async () => {
    const user = userEvent.setup();
    const { sent } = await visit();
    await user.type(nameField(), "  Jonas B.  ");
    await user.click(joinButton());
    await screen.findByText("Your token");
    expect(sent).toEqual([
      {
        url: "/api/v1/invites/accept",
        method: "POST",
        authorization: `Bearer ${SECRET}`,
        body: { name: "Jonas B." },
      },
    ]);
  });

  it("sends no name when it is empty, and Enter in the field joins", async () => {
    const user = userEvent.setup();
    const { sent } = await visit();
    await user.type(nameField(), "   {Enter}");
    await screen.findByText("Your token");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({});
  });

  it("is under way: Joining…, aria-disabled, the field read-only, one request", async () => {
    const user = userEvent.setup();
    const { sent } = await visit(
      undefined,
      () => new Promise<Response>(() => undefined),
    );
    await user.type(nameField(), "Jonas");
    await user.click(joinButton());
    const busy = joinButton();
    expect(busy.textContent).toBe("Joining…");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect((nameField() as HTMLInputElement).readOnly).toBe(true);
    expect(document.activeElement).toBe(busy);
    await user.click(busy);
    await user.type(nameField(), "{Enter}");
    expect(sent).toHaveLength(1);
  });

  it("refuses a control character before sending anything", async () => {
    const user = userEvent.setup();
    const { sent } = await visit();
    await user.click(nameField());
    await user.paste("Jo\u0007nas");
    await user.click(joinButton());
    const alert = within(main()).getByRole("alert");
    expect(alert.textContent).toBe("Use letters, digits and punctuation only.");
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    expect(nameField().getAttribute("aria-describedby")).toContain(alert.id);
    expect(sent).toEqual([]);
    await user.type(nameField(), "x");
    expect(within(main()).queryByRole("alert")).toBeNull();
    expect(nameField().getAttribute("aria-invalid")).toBeNull();
  });

  it("takes 80 characters of any script, and shows none as markup", async () => {
    const user = userEvent.setup();
    const { sent } = await visit();
    const odd = `<b>שלום</b> ${"ж".repeat(70)}`.slice(0, 80);
    await user.click(nameField());
    await user.paste(odd + "extra");
    expect((nameField() as HTMLInputElement).value).toBe(odd);
    await user.click(joinButton());
    await screen.findByText("Your token");
    expect(sent[0]?.body).toEqual({ name: odd });
    expect(document.querySelector("main b")).toBeNull();
  });
});

describe("the link (spec §5.1)", () => {
  it.each([
    ["no fragment", ""],
    ["an empty fragment", "#"],
    ["another fragment", "#main"],
    ["a short secret", `#kpl_inv_${"a".repeat(63)}`],
    ["a long secret", `#kpl_inv_${"a".repeat(65)}`],
    ["upper case", `#kpl_inv_${"A".repeat(64)}`],
    ["a sign-in token", `#kpl_mem_${"a".repeat(64)}`],
    ["a query-like fragment", `#sign-in=${SECRET}`],
  ])("%s goes to the incomplete state", async (_, hash) => {
    const { fetch } = await visit(hash);
    expect(heading().textContent).toBe("This invite link is incomplete");
    expect(texts()).toEqual([
      "Open the link from your invite again, and check you copied all of it. It ends with a long run of letters and digits.",
    ]);
    expect(document.title).toBe("Invite · Koopla");
    expect(screen.queryByLabelText("Your name")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    // Nothing moved focus on load, and nothing was asked of the hub.
    expect(document.activeElement).toBe(document.body);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is incomplete after a reload, which has no fragment any more", async () => {
    await visit();
    cleanup();
    forgetInvite();
    window.history.replaceState(null, "", "/invite");
    takeInviteLink(window.location, window.history);
    await renderDashboard({ path: "/invite" });
    expect(heading().textContent).toBe("This invite link is incomplete");
  });

  it("removes the whole fragment, even a malformed one, and keeps path and query", () => {
    window.history.replaceState(null, "", "/invite?from=mail#kpl_inv_short");
    takeInviteLink(window.location, window.history);
    expect(window.location.hash).toBe("");
    expect(window.location.pathname + window.location.search).toBe(
      "/invite?from=mail",
    );
  });

  it("leaves a fragment on any other page alone", () => {
    window.history.replaceState(null, "", `/events#${SECRET}`);
    takeInviteLink(window.location, window.history);
    expect(window.location.hash).toBe(`#${SECRET}`);
  });
});

describe("every way the hub can refuse (spec §5.4)", () => {
  it.each([
    [
      "400 invite_invalid",
      () => problem(400, "invite_invalid"),
      "Invite · Koopla",
      "This invite link doesn't work",
      "Check you copied all of it, or ask an owner of the hub for a new one.",
    ],
    [
      "410 invite_expired",
      () => problem(410, "invite_expired"),
      "Invite expired · Koopla",
      "This invite has expired",
      "Invites last 7 days. Ask an owner of the hub to invite you again.",
    ],
    [
      "410 invite_used",
      () => problem(410, "invite_used"),
      "Invite used · Koopla",
      "This invite has already been used",
      "If you joined with it, sign in with your token. If you didn't, tell an owner of the hub.",
    ],
    [
      "410 invite_revoked",
      () => problem(410, "invite_revoked"),
      "Invite withdrawn · Koopla",
      "This invite was withdrawn",
      "Ask an owner of the hub for a new one.",
    ],
  ])("%s", async (_, answer, title, h1, body) => {
    const user = userEvent.setup();
    await visit(undefined, answer);
    await user.click(joinButton());
    await waitFor(() => {
      expect(heading().textContent).toBe(h1);
    });
    expect(texts()).toEqual([body]);
    expect(document.title).toBe(title);
    // The form is gone, and the new heading has the focus the button lost.
    expect(screen.queryByLabelText("Your name")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  it("links 'sign in' to the dashboard", async () => {
    const user = userEvent.setup();
    await visit(undefined, () => problem(410, "invite_used"));
    await user.click(joinButton());
    const link = await within(main()).findByRole("link", { name: "sign in" });
    expect(link.getAttribute("href")).toBe("/");
  });

  it("names nothing about the hub, the inviter or the email", async () => {
    const user = userEvent.setup();
    await visit(undefined, () =>
      problem(410, "invite_expired", {
        detail: "jonas@acme.io was invited by Alex N. to hub.local",
      }),
    );
    await user.click(joinButton());
    await screen.findByText("This invite has expired");
    expect(document.body.textContent).not.toMatch(/jonas|Alex|hub\.local|acme/);
  });

  it("says what the hub says about the name, under the field, and keeps the form", async () => {
    const user = userEvent.setup();
    await visit(undefined, () =>
      problem(422, "members_invalid", {
        problems: [
          { code: "too_long", at: "/name", message: "The name is too long." },
        ],
      }),
    );
    await user.type(nameField(), "Jonas");
    await user.click(joinButton());
    const alert = await within(main()).findByRole("alert");
    expect(alert.textContent).toBe("The name is too long.");
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    expect(nameField().getAttribute("aria-describedby")).toContain(alert.id);
    expect((nameField() as HTMLInputElement).value).toBe("Jonas");
    expect((nameField() as HTMLInputElement).readOnly).toBe(false);
    expect(joinButton().textContent).toBe("Join the hub");
    expect(document.title).toBe("Join a hub · Koopla");
  });

  it("falls back to its own words for a name the hub refuses without saying why", async () => {
    const user = userEvent.setup();
    await visit(undefined, () => problem(422, "members_invalid"));
    await user.click(joinButton());
    expect((await within(main()).findByRole("alert")).textContent).toBe(
      "The hub didn't accept this name.",
    );
  });

  it("says the hub can't be reached, under the button, and lets the next try work", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    await visit(undefined, () =>
      ++attempt === 1
        ? Promise.reject(new TypeError("Failed to fetch"))
        : json(201, accepted()),
    );
    await user.click(joinButton());
    const alert = await within(main()).findByRole("alert");
    expect(alert.textContent).toBe("Couldn't reach the hub. Try again.");
    expect(joinButton().compareDocumentPosition(alert)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await user.click(joinButton());
    await screen.findByText("Your token");
    expect(
      within(main())
        .queryAllByRole("alert")
        .every((a) => a.textContent === ""),
    ).toBe(true);
  });

  it("says what the hub said for anything else", async () => {
    const user = userEvent.setup();
    await visit(undefined, () =>
      problem(500, "internal", { detail: "The hub failed." }),
    );
    await user.click(joinButton());
    expect((await within(main()).findByRole("alert")).textContent).toBe(
      "Couldn't join: The hub failed. Try again.",
    );
    expect(screen.getByLabelText("Your name")).toBeTruthy();
  });

  it("says the status when the hub gave no message", async () => {
    const user = userEvent.setup();
    await visit(undefined, () =>
      Promise.resolve(new Response(null, { status: 502 })),
    );
    await user.click(joinButton());
    expect((await within(main()).findByRole("alert")).textContent).toBe(
      "Couldn't join: The hub answered 502. Try again.",
    );
  });
});

describe("joined: the token, once (spec §5.3)", () => {
  const join = async (
    answer: InviteAccepted = accepted(),
    name = "Jonas B.",
  ) => {
    const user = userEvent.setup();
    const view = await visit(undefined, () => json(201, answer));
    await user.type(nameField(), name);
    await user.click(joinButton());
    await screen.findByText("Your token");
    return { user, ...view };
  };

  it("greets by name, says the role, and moves focus to the heading", async () => {
    await join();
    expect(heading().textContent).toBe("✓You're in, Jonas B.");
    expect(document.activeElement).toBe(heading());
    const check = within(heading()).getByText("✓");
    expect(check.getAttribute("aria-hidden")).toBe("true");
    expect(check.className).toContain("text-accent-fg");
    expect(document.title).toBe("Joined · Koopla");
    expect(texts()[0]).toBe(
      "You're a viewer on this hub. You're signed in to the dashboard in this browser.",
    );
  });

  it.each([
    ["viewer", "a viewer"],
    ["editor", "an editor"],
    ["owner", "an owner"],
  ] as const)("says the role of %s", async (role, words) => {
    await join(accepted("Jonas B.", role));
    expect(texts()[0]).toBe(
      `You're ${words} on this hub. You're signed in to the dashboard in this browser.`,
    );
  });

  it("shows the whole token, wrapping, with a copy button the warning describes", async () => {
    await join();
    expect(TOKEN).toHaveLength(72);
    const code = within(main()).getByText(TOKEN);
    expect(code.className).toContain("break-all");
    expect(code.className).toContain("select-all");
    const copy = within(main()).getByRole("button", { name: "Copy token" });
    const warning = within(main()).getByText(/^Copy it now and keep it/);
    expect(copy.getAttribute("aria-describedby")).toBe(warning.id);
    expect(warning.textContent).toBe(
      "Copy it now and keep it in your password manager. It's shown only this once. Sign in with it in another browser, or use it with the koopla CLI as KOOPLA_OPERATOR_TOKEN.",
    );
    expect(
      [...warning.querySelectorAll("code")].map((c) => c.textContent),
    ).toEqual(["koopla", "KOOPLA_OPERATOR_TOKEN"]);
    expect(within(main()).getByText("Your token")).toBeTruthy();
  });

  it("copies the token and says so politely", async () => {
    const { user } = await join();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    await user.click(screen.getByRole("button", { name: "Copy token" }));
    expect(writeText).toHaveBeenLastCalledWith(TOKEN);
    await waitFor(() => {
      expect(
        screen
          .getAllByRole("status")
          .map((s) => s.textContent)
          .join(""),
      ).toBe("Token copied");
    });
  });

  it("selects the token when the clipboard isn't there", async () => {
    const { user } = await join();
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    await user.click(screen.getByRole("button", { name: "Copy token" }));
    await waitFor(() => {
      expect(within(main()).getByRole("alert").textContent).toMatch(
        /^Copy didn't work\. The token is selected: press (⌘C|Ctrl\+C)\.$/,
      );
    });
    expect(window.getSelection()?.toString()).toBe(TOKEN);
  });

  it("offers the dashboard as a link to /, after Copy token in the tab order", async () => {
    const { user } = await join();
    const open = screen.getByRole("link", { name: "Open the dashboard" });
    expect(open.getAttribute("href")).toBe("/");
    expect(open.hasAttribute("target")).toBe(false);
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Copy token" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(open);
  });

  it("does nothing on Esc, and asks nothing before leaving", async () => {
    const { user } = await join();
    const leave = vi.fn();
    window.addEventListener("beforeunload", leave);
    await user.keyboard("{Escape}");
    expect(screen.getByText(TOKEN)).toBeTruthy();
    expect(heading().textContent).toBe("✓You're in, Jonas B.");
    window.removeEventListener("beforeunload", leave);
    expect(leave).not.toHaveBeenCalled();
  });

  it("wraps a 80-character name and never reads it as markup", async () => {
    const name = `<i>${"W".repeat(77)}`;
    await join(accepted(name), "x");
    expect(heading().textContent).toBe(`✓You're in, ${name}`);
    expect(heading().className).toContain("break-words");
    expect(heading().querySelector("i")).toBeNull();
  });

  it("is a page of its own: no shell, no stream", async () => {
    const { live } = await join();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(live.start).not.toHaveBeenCalled();
  });
});

describe("the secret and the token stay out of everything (spec §5.1, §11)", () => {
  it("never reach the query cache, storage, a URL or the document", async () => {
    const user = userEvent.setup();
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
    ];
    const { queryClient, fetch, router } = await visit();
    await user.type(nameField(), "Jonas B.");
    await user.click(joinButton());
    await screen.findByText("Your token");

    const seen = (value: unknown) => JSON.stringify(value);
    const dump = (storage: Storage) =>
      seen(Object.fromEntries(Object.entries(storage)));
    // The test seeds the apps list; nothing else was ever fetched or kept.
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    ).toEqual([["apps"]]);
    expect(seen(queryClient.getQueryCache().getAll())).not.toContain("kpl_");
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
    for (const text of [SECRET, TOKEN]) {
      expect(dump(window.localStorage)).not.toContain(text);
      expect(dump(window.sessionStorage)).not.toContain(text);
      expect(document.cookie).not.toContain(text);
      expect(window.location.href).not.toContain(text);
      expect(router.state.location.href).not.toContain(text);
      for (const log of logs) expect(seen(log.mock.calls)).not.toContain(text);
    }
    // The secret is only ever the bearer of the one call, never in its URL
    // or body, and never on the page.
    for (const [url, init] of fetch.mock.calls) {
      expect(seen(url)).not.toContain(SECRET);
      expect(seen(init?.body)).not.toContain(SECRET);
    }
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(
      window.history.state === null ||
        !seen(window.history.state).includes(SECRET),
    ).toBe(true);
  });

  it("is forgotten once the invite is used", async () => {
    const user = userEvent.setup();
    const { sent } = await visit();
    await user.click(joinButton());
    await screen.findByText("Your token");
    expect(sent).toHaveLength(1);
    // A new render of the page has no secret to send.
    cleanup();
    await renderDashboard({ path: "/invite" });
    expect(heading().textContent).toBe("This invite link is incomplete");
  });
});

describe("started as the browser starts it", () => {
  let root: HTMLElement;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.append(root);
  });

  afterEach(() => {
    act(() => {
      stop?.();
    });
    stop = undefined;
    root.remove();
  });

  it("removes the fragment before any request or render, and requests nothing until Join", async () => {
    const user = userEvent.setup();
    const requests: {
      url: string;
      href: string;
      authorization: string | null;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        requests.push({
          url,
          href: window.location.href,
          authorization: new Headers(init?.headers).get("Authorization"),
        });
        return json(201, accepted());
      }),
    );
    window.history.replaceState(null, "", `/invite#${SECRET}`);
    const replaces: { url: unknown; rendered: boolean; requests: number }[] =
      [];
    vi.spyOn(window.history, "replaceState").mockImplementation(function (
      this: History,
      ...args
    ) {
      replaces.push({
        url: args[2],
        rendered: root.childElementCount > 0,
        requests: requests.length,
      });
      History.prototype.replaceState.apply(this, args);
    });
    act(() => {
      stop = startDashboard(root);
    });
    expect(replaces[0]).toEqual({
      url: "/invite",
      rendered: false,
      requests: 0,
    });
    expect(window.location.hash).toBe("");
    await screen.findByRole("heading", {
      level: 1,
      name: "You're invited to a Koopla hub",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Join the hub" }));
    await screen.findByText("Your token");
    expect(requests).toEqual([
      {
        url: "/api/v1/invites/accept",
        href: expect.not.stringContaining("#") as string,
        authorization: `Bearer ${SECRET}`,
      },
    ]);
    expect(document.body.innerHTML).not.toContain(SECRET);
  });
});

describe.each(["light", "dark"])("axe, in the %s theme", (theme) => {
  const violations = async () =>
    (
      await axe.run(document.body, {
        rules: { "color-contrast": { enabled: false } },
      })
    ).violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    );

  beforeEach(() => {
    document.documentElement.dataset["theme"] = theme;
  });
  afterEach(() => {
    delete document.documentElement.dataset["theme"];
  });

  it("finds nothing in the form", async () => {
    await visit();
    expect(await violations()).toEqual([]);
  });

  it("finds nothing in the form with a name error", async () => {
    const user = userEvent.setup();
    await visit(undefined, () => problem(422, "members_invalid"));
    await user.click(joinButton());
    await within(main()).findByRole("alert");
    expect(await violations()).toEqual([]);
  });

  it("finds nothing in the form with a network error", async () => {
    const user = userEvent.setup();
    await visit(undefined, () => Promise.reject(new TypeError("down")));
    await user.click(joinButton());
    await within(main()).findByRole("alert");
    expect(await violations()).toEqual([]);
  });

  it.each([
    ["incomplete", undefined],
    ["expired", () => problem(410, "invite_expired")],
    ["used", () => problem(410, "invite_used")],
  ] as const)("finds nothing in the %s state", async (name, answer) => {
    const user = userEvent.setup();
    await visit(name === "incomplete" ? "" : undefined, answer);
    if (answer) await user.click(joinButton());
    await waitFor(() => {
      expect(heading().textContent).not.toBe("You're invited to a Koopla hub");
    });
    expect(await violations()).toEqual([]);
  });

  it("finds nothing once joined", async () => {
    const user = userEvent.setup();
    await visit();
    await user.click(joinButton());
    await screen.findByText("Your token");
    expect(await violations()).toEqual([]);
  });
});
