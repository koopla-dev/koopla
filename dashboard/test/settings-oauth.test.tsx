// Settings › Pairing and tokens: an MCP server's OAuth sign-in
// (design/specs/dashboard-settings-server-credential.md §8, ADR-0034 §7,
// §13), on the whole dashboard with a fake hub API.
import type {
  App,
  Consent,
  Problem,
  RefreshFailure,
  ServerCredential,
} from "@koopla/spec/types";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { queryKeys } from "../src/api/queries.js";
import { hoursMinutes } from "../src/ui/time.js";
import { FakeHubApi, problem, STATE_SENTINEL, token } from "./hub-api.js";
import { app, renderDashboard } from "./render.js";

const MAILER_URL = "https://mailer.acme.internal/mcp";
const MAILER = "kpl_live_c1a8…";
const SET_AT = "2026-12-12T10:00:00.000Z";

const mcpApp = (id: string, url: string): App => ({
  ...app(id, "mcp"),
  transport: { kind: "mcp", url },
});

const bearer = (state: ServerCredential["state"] = "ok"): ServerCredential => ({
  kind: "bearer",
  origin: "https://mailer.acme.internal",
  setAt: SET_AT,
  state,
});

const oauth = (
  state: ServerCredential["state"] = "ok",
  refreshFailure: RefreshFailure | null = null,
  origin = "https://mailer.acme.internal",
): ServerCredential => ({
  kind: "oauth",
  origin,
  setAt: SET_AT,
  state,
  issuer: "https://auth.acme.internal",
  expiresAt: "2026-12-12T11:00:00.000Z",
  refreshFailure,
});

const mailer = (serverCredential: ServerCredential | null = null) =>
  token(
    "mailer",
    {
      scopes: ["actions:serve"],
      createdAt: "2026-12-07T09:00:00.000Z",
      serverCredential,
    },
    0xc1a8,
  );
const shop = token("shop", {}, 3);

let hub: FakeHubApi;

beforeEach(() => {
  hub = new FakeHubApi();
  hub.tokens = [mailer(), shop];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const APPS = [mcpApp("mailer", MAILER_URL), app("shop")];

const open = (apps: App[] = APPS) =>
  renderDashboard({ path: "/settings/pairing", api: hub.handle, apps });

const status = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
const table = () => screen.getByRole("table", { name: "App tokens" });
const row = (prefix: string) => {
  const tr = within(table()).getAllByText(prefix)[0]?.closest("tr");
  if (!tr) throw new Error(`no row for ${prefix}`);
  return tr;
};
const lineOf = (prefix: string): HTMLElement => {
  const next = row(prefix).nextElementSibling;
  if (!(next instanceof HTMLElement)) throw new Error(`no row after ${prefix}`);
  return next;
};
const lineText = () => lineOf(MAILER).querySelector("p")?.textContent;
const lineButtons = () =>
  within(lineOf(MAILER))
    .queryAllByRole("button")
    .map((b) => b.textContent);
const signInButton = () =>
  screen.getByRole("button", {
    name: /^Sign in (with OAuth|again) for mailer$/,
  });
const panel = () => screen.getByRole("region", { name: /Sign(ed)? in to/ });
const queryPanel = () =>
  screen.queryByRole("region", { name: /Sign(ed)? in to/ });
const link = () =>
  within(panel()).getByRole("link", {
    name: "Open auth.acme.internal to sign in (opens in a new tab)",
  });
const alertLine = () =>
  within(panel())
    .getAllByRole("alert")
    .map((a) => a.textContent)
    .join("");
const gets = () =>
  hub.requests.filter((r) => r.startsWith("GET /api/v1/consents/")).length;

type User = ReturnType<typeof userEvent.setup>;

async function openSignIn(user: User) {
  await within(table()).findByText(MAILER);
  await user.click(signInButton());
}

/** Opens the panel and waits for its link. */
async function ready(user: User) {
  await openSignIn(user);
  await within(panel()).findByRole("link");
  return panel();
}

/** The stream says a sign-in finished, as connectToHub passes it on. */
const consentsTopic = (rendered: Awaited<ReturnType<typeof open>>) =>
  act(() => rendered.queryClient.invalidateQueries({ queryKey: ["consents"] }));

const firstId = "cs_0000000000000001";

describe("the credential line: OAuth states (spec §8.1)", () => {
  it("ok: the issuer's host and when it was signed in", async () => {
    hub.tokens = [mailer(oauth())];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineText()).toBe("OAuth at auth.acme.internal · signed in Dec 12");
    const p = lineOf(MAILER).querySelector("p");
    expect(p?.className).toContain("text-text-muted");
    const host = within(lineOf(MAILER)).getByText("auth.acme.internal");
    expect(host.tagName).toBe("BDI");
    expect(host.className).toContain("font-mono");
    expect(host.className).toContain("break-all");
    const time = within(lineOf(MAILER)).getByText("Dec 12");
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("dateTime")).toBe(SET_AT);
    expect(time.getAttribute("title")).toMatch(/^December 12, 2026 at /);
  });

  it("couldn't refresh: since a time today, retrying, as a warning", async () => {
    const at = new Date();
    at.setHours(14, 2, 0, 0);
    hub.tokens = [
      mailer(
        oauth("ok", {
          at: at.toISOString(),
          failure: "unreachable",
          error: null,
        }),
      ),
    ];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineText()).toBe(
      "OAuth at auth.acme.internal · couldn't refresh since 14:02, retrying",
    );
    const warning = within(lineOf(MAILER)).getByText(/^couldn't refresh since/);
    expect(warning.className).toContain("text-status-warning");
    expect(within(warning).getByText("14:02").tagName).toBe("TIME");
    expect(
      lineOf(MAILER).querySelector("svg")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(lineButtons()).toEqual(["Sign in again", "Use a bearer token"]);
  });

  it("couldn't refresh since another day: the date", async () => {
    hub.tokens = [
      mailer(
        oauth("ok", {
          at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          failure: "unreachable",
          error: null,
        }),
      ),
    ];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineText()).toMatch(
      /^OAuth at auth\.acme\.internal · couldn't refresh since [A-Z][a-z]{2} \d{1,2}(, \d{4})?, retrying$/,
    );
  });

  it.each([
    [
      "refused, with the error code",
      oauth("needs_consent", {
        at: SET_AT,
        failure: "refused",
        error: "invalid_grant",
      }),
      "Sign in again · auth.acme.internal refused to refresh the hub's access (invalid_grant)",
    ],
    [
      "refused, without one",
      oauth("needs_consent", { at: SET_AT, failure: "refused", error: null }),
      "Sign in again · auth.acme.internal refused to refresh the hub's access",
    ],
    [
      "no refresh token",
      oauth("needs_consent", {
        at: SET_AT,
        failure: "no_refresh_token",
        error: null,
      }),
      "Sign in again · the hub's access at auth.acme.internal ended, and it can't renew it on its own",
    ],
  ])("needs a sign-in again, %s: the action first", async (_, c, text) => {
    hub.tokens = [mailer(c)];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineText()).toBe(text);
    expect(
      within(lineOf(MAILER)).getByText("Sign in again", { selector: "span" })
        .className,
    ).toContain("text-status-warning");
    expect(lineButtons()).toEqual(["Sign in again"]);
  });

  it("writes the error code in font-mono", async () => {
    hub.tokens = [
      mailer(
        oauth("needs_consent", {
          at: SET_AT,
          failure: "refused",
          error: "invalid_grant",
        }),
      ),
    ];
    await open();
    await within(table()).findByText(MAILER);
    const code = within(lineOf(MAILER)).getByText("invalid_grant");
    expect(code.tagName).toBe("BDI");
    expect(code.className).toContain("font-mono");
  });

  it("unreadable and for another address, as the bearer token's", async () => {
    hub.tokens = [mailer(oauth("unreadable"))];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineText()).toBe(
      "OAuth sign-in unreadable · sealed with another key file",
    );
    cleanup();
    hub.tokens = [
      mailer(oauth("other_origin", null, "https://old.acme.internal")),
    ];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineText()).toBe(
      "OAuth sign-in for old.acme.internal · mailer moved to mailer.acme.internal, so it isn't sent",
    );
  });

  it("shows the state the hub ranked first: unreadable over a refusal", async () => {
    hub.tokens = [
      mailer(
        oauth("unreadable", {
          at: SET_AT,
          failure: "refused",
          error: "invalid_grant",
        }),
      ),
    ];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineText()).toBe(
      "OAuth sign-in unreadable · sealed with another key file",
    );
  });
});

describe("which actions show (spec §8.2)", () => {
  it.each([
    ["none", null, ["Sign in with OAuth", "Set bearer token"]],
    [
      "a bearer token",
      bearer(),
      ["Sign in with OAuth", "Replace bearer token"],
    ],
    [
      "an unreadable bearer token",
      bearer("unreadable"),
      ["Sign in with OAuth", "Replace bearer token"],
    ],
    ["OAuth", oauth(), ["Sign in again", "Use a bearer token"]],
    [
      "OAuth for another address",
      oauth("other_origin", null, "https://old.acme.internal"),
      ["Sign in again", "Use a bearer token"],
    ],
    [
      "OAuth that needs a sign-in",
      oauth("needs_consent", {
        at: SET_AT,
        failure: "no_refresh_token",
        error: null,
      }),
      ["Sign in again"],
    ],
  ])("%s: %j", async (_, c, buttons) => {
    hub.tokens = [mailer(c)];
    await open();
    await within(table()).findByText(MAILER);
    expect(lineButtons()).toEqual(buttons);
    for (const button of within(lineOf(MAILER)).getAllByRole("button")) {
      expect(button.getAttribute("aria-label")).toBe(
        `${button.textContent} for mailer`,
      );
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.getAttribute("aria-controls")).toBe(
        `credential-panel-${mailer().id}`,
      );
    }
  });

  it("Use a bearer token opens §3's panel, saying the sign-in stays", async () => {
    const user = userEvent.setup();
    hub.tokens = [mailer(oauth())];
    hub.credentialAnswer = problem(502, "mcp_unreachable", "401.", {
      reason: "authorization_refused",
    });
    await open();
    await within(table()).findByText(MAILER);
    await user.click(
      screen.getByRole("button", { name: "Use a bearer token for mailer" }),
    );
    const region = screen.getByRole("region", {
      name: "Bearer token for mailer",
    });
    expect(region.textContent).toContain(
      "The current sign-in stays until this one works.",
    );
    expect(region.textContent).not.toContain("The stored token");
    expect(lineButtons()).toEqual([]);
    await user.type(within(region).getByLabelText("Bearer token"), "sk_x");
    await user.click(
      within(region).getByRole("button", { name: "Save token" }),
    );
    await waitFor(() => {
      expect(within(region).getByRole("alert").textContent).toBe(
        "mailer.acme.internal refused this token. Check it with whoever runs the server. Nothing was stored, and the current sign-in stays.",
      );
    });
    await user.keyboard("{Escape}");
    // The bearer panel returns focus to its own button.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Use a bearer token for mailer" }),
    );
  });

  async function bearerPanelFor(
    user: User,
    credential: ServerCredential,
  ): Promise<HTMLElement> {
    hub.tokens = [mailer(credential)];
    await open();
    await within(table()).findByText(MAILER);
    await user.click(
      screen.getByRole("button", { name: "Use a bearer token for mailer" }),
    );
    return screen.getByRole("region", { name: "Bearer token for mailer" });
  }

  it("Use a bearer token on an unreadable sign-in: the note speaks of the sign-in", async () => {
    const region = await bearerPanelFor(userEvent.setup(), oauth("unreadable"));
    expect(region.textContent).toContain(
      "The hub can't open the stored sign-in: it was sealed with another key file. If the hub started with the wrong --sealing-key-file, restart it with the right one and the sign-in comes back. Otherwise, paste a bearer token here, or close this and sign in again.",
    );
    expect(region.textContent).not.toContain("The stored token");
    expect(within(region).getByText("--sealing-key-file").tagName).toBe("CODE");
  });

  it("Use a bearer token on a sign-in for another address: the note speaks of the sign-in", async () => {
    const region = await bearerPanelFor(
      userEvent.setup(),
      oauth("other_origin", null, "https://old.acme.internal"),
    );
    expect(region.textContent).toContain(
      "The stored sign-in was given for old.acme.internal, and mailer is now at mailer.acme.internal, so the hub doesn't send it there. Paste a token for the new address, or close this and sign in again.",
    );
    expect(region.textContent).not.toContain("The stored token");
  });
});

describe("the sign-in panel: starting (spec §8.3, phase 1)", () => {
  it("sends the POST at once, focuses the heading, and names the server after 200 ms", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    hub.consentAnswer = "never";
    await open();
    await openSignIn(user);
    const region = panel();
    expect(region.tagName).toBe("SECTION");
    expect(region.id).toBe(`credential-panel-${mailer().id}`);
    expect(region.closest("tr")?.previousElementSibling).toBe(lineOf(MAILER));
    const heading = within(region).getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe("Sign in to mailer with OAuth");
    expect(within(heading).getByText("mailer").tagName).toBe("BDI");
    expect(document.activeElement).toBe(heading);
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(hub.consentRequests).toEqual([mailer().id]);
    expect(lineButtons()).toEqual([]);
    expect(region.textContent).not.toContain("Finding where");

    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(within(region).getByText(/^Finding where/).textContent).toBe(
      "Finding where mailer.acme.internal signs in…",
    );
    expect(status()).toBe("Finding where mailer.acme.internal signs in…");
    expect(hub.consentRequests).toHaveLength(1);
  });

  it("Cancel closes it and focuses the line's first button", async () => {
    const user = userEvent.setup();
    hub.consentAnswer = "never";
    await open();
    await openSignIn(user);
    await user.click(within(panel()).getByRole("button", { name: "Cancel" }));
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(signInButton());
  });
});

describe("the sign-in panel: ready and waiting (spec §8.3, phase 2)", () => {
  it("shows a link that opens a new tab without an opener or referrer, and focuses it", async () => {
    const user = userEvent.setup();
    await open();
    const region = await ready(user);
    const a = link();
    expect(a.getAttribute("href")).toBe(
      hub.consents.get(firstId)?.authorizationUrl,
    );
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.textContent).toBe(
      "Open auth.acme.internal ↗ to sign in (opens in a new tab)",
    );
    expect(document.activeElement).toBe(a);
    expect(region.getAttribute("aria-busy")).toBeNull();
    expect(region.textContent).toContain(
      "The hub signs in at auth.acme.internal as you, and calls mailer's tools with the access you allow.",
    );
    expect(region.textContent).not.toContain("stays");
    const expires = hub.consents.get(firstId)?.expiresAt ?? "";
    const until = within(region).getByText(
      hoursMinutes(new Date(expires).getTime()),
    );
    expect(until.tagName).toBe("TIME");
    expect(until.parentElement?.textContent).toBe(
      `Opens in a new tab, and works once, until ${hoursMinutes(new Date(expires).getTime())}.`,
    );
    expect(within(region).queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(within(region).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(region.textContent).not.toContain("Waiting for you");
  });

  it.each([
    [bearer(), "The current bearer token stays until it works."],
    [oauth(), "The current sign-in stays until the new one works."],
  ])("says what stays: %j", async (c, stays) => {
    const user = userEvent.setup();
    hub.tokens = [mailer(c)];
    await open();
    const region = await ready(user);
    expect(region.textContent).toContain(`with the access you allow. ${stays}`);
  });

  it("shows waiting once the link is followed, and stays", async () => {
    const user = userEvent.setup();
    await open();
    const region = await ready(user);
    link().addEventListener("click", (e) => {
      e.preventDefault();
    });
    await user.click(link());
    expect(within(region).getByText(/^Waiting for you/).textContent).toBe(
      "Waiting for you to sign in at auth.acme.internal…",
    );
    expect(link()).toBeTruthy();
    expect(document.activeElement).toBe(link());
    expect(status()).not.toContain("Waiting");
  });

  it("shows waiting when the window loses focus", async () => {
    const user = userEvent.setup();
    await open();
    const region = await ready(user);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(within(region).getByText(/^Waiting for you/)).toBeTruthy();
  });

  it("refetches the sign-in on the consents topic and when the window gets focus", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    expect(gets()).toBe(0);
    await consentsTopic(rendered);
    await waitFor(() => {
      expect(gets()).toBe(1);
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(gets()).toBe(2);
    });
  });

  it("asks once more at expiresAt, and a sign-in still pending then has expired", async () => {
    const user = userEvent.setup();
    hub.consentPatch = {
      expiresAt: new Date(Date.now() + 300).toISOString(),
    };
    await open();
    await ready(user);
    await waitFor(() => {
      expect(alertLine()).toBe(
        "The sign-in wasn't finished in time, or the hub restarted. Nothing was stored.",
      );
    });
    expect(gets()).toBe(1);
    expect(document.activeElement).toBe(
      within(panel()).getByRole("button", { name: "Try again" }),
    );
  });

  it("Esc closes it and focuses the first button", async () => {
    const user = userEvent.setup();
    await open();
    await ready(user);
    await user.keyboard("{Escape}");
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(signInButton());
  });
});

describe("the address note (spec §8.3)", () => {
  const here = window.location.host;
  const origin = window.location.origin;
  const noteOf = () =>
    within(panel())
      .queryAllByText(/^After the sign-in/)
      .map((n) => n.closest("p")?.textContent);

  it("none when the redirect is at the dashboard's own address", async () => {
    const user = userEvent.setup();
    await open();
    await ready(user);
    expect(noteOf()).toEqual([]);
  });

  it("none for localhost against 127.0.0.1 on one port", async () => {
    const user = userEvent.setup();
    const port = window.location.port;
    hub.consentPatch = {
      redirectUri: `http://127.0.0.1:${port}/api/v1/oauth/callback`,
    };
    expect(window.location.hostname).toBe("localhost");
    await open();
    await ready(user);
    expect(noteOf()).toEqual([]);
  });

  it("a loopback redirect: the hub's own machine", async () => {
    const user = userEvent.setup();
    hub.consentPatch = {
      redirectUri: "http://127.0.0.1:7400/api/v1/oauth/callback",
    };
    await open();
    await ready(user);
    expect(noteOf()).toEqual([
      `After the sign-in, your browser goes to 127.0.0.1:7400, the hub's own machine, but this dashboard is open at ${here}. If this browser isn't on that machine, restart the hub with --public-url ${origin}.`,
    ]);
    const flag = within(panel()).getByText(`--public-url ${origin}`);
    expect(flag.tagName).toBe("CODE");
    expect(link()).toBeTruthy();
  });

  it("another address: whether this browser can reach it", async () => {
    const user = userEvent.setup();
    hub.consentPatch = {
      redirectUri: "https://hub-old.acme.internal/api/v1/oauth/callback",
    };
    await open();
    await ready(user);
    expect(noteOf()).toEqual([
      `After the sign-in, your browser goes to hub-old.acme.internal, but this dashboard is open at ${here}. If this browser can't reach the hub there, restart the hub with --public-url ${origin}.`,
    ]);
  });
});

describe("the sign-in panel: done (spec §8.3, phase 3)", () => {
  it("shows once the tokens are refetched, focuses its heading and announces", async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finished = false;
    const rendered = await renderDashboard({
      path: "/settings/pairing",
      apps: APPS,
      api: (url, init) =>
        finished && url === "/api/v1/tokens"
          ? gate.then(() => hub.handle(url, init))
          : hub.handle(url, init),
    });
    await ready(user);
    hub.finish(firstId, { state: "done", reason: null, error: null });
    finished = true;
    await consentsTopic(rendered);
    await waitFor(() => {
      expect(gets()).toBe(1);
    });
    // Still the link until the tokens have the new credential.
    expect(link()).toBeTruthy();
    expect(lineText()).toBe("No sign-in or bearer token");
    release();
    const heading = await within(panel()).findByRole("heading", {
      name: "Signed in to mailer with OAuth",
    });
    expect(heading.textContent).toBe("✓ Signed in to mailer with OAuth");
    expect(document.activeElement).toBe(heading);
    expect(panel().textContent).toContain(
      "The hub now calls mailer's tools with access from auth.acme.internal.",
    );
    expect(lineText()).toMatch(/^OAuth at auth\.acme\.internal · signed in /);
    expect(status()).toBe("Signed in to mailer with OAuth.");
    expect(
      rendered.fetch.mock.calls.some(([url]) => url === "/api/v1/apps"),
    ).toBe(true);

    await user.click(within(panel()).getByRole("button", { name: "Done" }));
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Sign in again for mailer" }),
    );
  });

  it("Close doesn't stop it: the line updates later and it is announced", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    await user.click(within(panel()).getByRole("button", { name: "Close" }));
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(signInButton());
    hub.finish(firstId, { state: "done", reason: null, error: null });
    await act(() =>
      rendered.queryClient.invalidateQueries({ queryKey: queryKeys.tokens }),
    );
    await waitFor(() => {
      expect(lineText()).toMatch(/^OAuth at auth\.acme\.internal/);
    });
    expect(status()).toBe("Signed in to mailer with OAuth.");
    // Focus stays where it was.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Sign in again for mailer" }),
    );
  });

  it("an update after Close that isn't a new sign-in isn't announced", async () => {
    const user = userEvent.setup();
    hub.tokens = [mailer(oauth())];
    const rendered = await open();
    await ready(user);
    await user.click(within(panel()).getByRole("button", { name: "Close" }));
    await act(() =>
      rendered.queryClient.invalidateQueries({ queryKey: queryKeys.tokens }),
    );
    expect(status()).toBe("");
  });
});

describe("the sign-in panel: failed (spec §8.3, phase 4)", () => {
  const endings: [string, ServerCredential | null, string][] = [
    ["none", null, "Nothing was stored."],
    ["a bearer token", bearer(), "The current bearer token stays."],
    ["OAuth", oauth(), "The current sign-in stays."],
  ];
  const failed = (
    reason: NonNullable<Consent["reason"]>,
    error: string | null = null,
  ) => ({ state: "failed" as const, reason, error });

  it.each([
    [failed("denied"), "You denied access at auth.acme.internal."],
    [
      failed("refused", "invalid_scope"),
      "auth.acme.internal refused the sign-in (invalid_scope).",
    ],
    [failed("refused"), "auth.acme.internal refused the sign-in."],
    [
      failed("token_request_failed"),
      "auth.acme.internal didn't give the hub a token after the sign-in.",
    ],
    [
      failed("tools_unlisted"),
      "The hub signed in, but mailer.acme.internal didn't list its tools with that access. Check that the account can use them.",
    ],
    [
      failed("expired"),
      "The sign-in wasn't finished in time, or the hub restarted.",
    ],
  ])("the hub says %j", async (outcome, why) => {
    for (const [, stored, ending] of endings) {
      const user = userEvent.setup();
      hub = new FakeHubApi();
      hub.tokens = [mailer(stored), shop];
      const rendered = await open();
      await ready(user);
      hub.finish(firstId, outcome);
      await consentsTopic(rendered);
      await waitFor(() => {
        expect(alertLine()).toBe(`${why} ${ending}`);
      });
      const region = panel();
      expect(
        within(region).getByRole("heading", { level: 3 }).textContent,
      ).toBe("Sign in to mailer with OAuth");
      expect(within(region).queryByRole("link")).toBeNull();
      expect(region.textContent).not.toContain("Opens in a new tab");
      expect(
        within(region)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual(["Try again", "Close"]);
      expect(document.activeElement).toBe(
        within(region).getByRole("button", { name: "Try again" }),
      );
      cleanup();
    }
  });

  it("writes the refusal's code in font-mono", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    hub.finish(firstId, failed("refused", "invalid_scope"));
    await consentsTopic(rendered);
    const code = await within(panel()).findByText("invalid_scope");
    expect(code.tagName).toBe("CODE");
  });

  const unavailable = (
    reason: NonNullable<Problem["reason"]>,
    detail = "No.",
    extra: Partial<Problem> = {
      authorizationServer: "https://auth.acme.internal",
    },
  ) => problem(502, "oauth_unavailable", detail, { reason, ...extra });

  it.each([
    [
      "no_metadata",
      () => unavailable("no_metadata", "No.", {}),
      "mailer.acme.internal answered without the OAuth details the hub needs, so it can't sign in. If it takes a bearer token, use one.",
    ],
    [
      "metadata_invalid",
      () => unavailable("metadata_invalid", "resource doesn't match", {}),
      "mailer.acme.internal's OAuth details aren't valid: resource doesn't match.",
    ],
    [
      "no_pkce",
      () => unavailable("no_pkce"),
      "auth.acme.internal doesn't offer PKCE with S256, and the hub won't sign in without it.",
    ],
    [
      "no_registration",
      () => unavailable("no_registration"),
      "auth.acme.internal doesn't let the hub register itself, and the hub can't sign in any other way yet. If the server takes a bearer token, use one.",
    ],
    [
      "no_registration, with no issuer",
      () => unavailable("no_registration", "No.", {}),
      "The server's authorization server doesn't let the hub register itself, and the hub can't sign in any other way yet. If the server takes a bearer token, use one.",
    ],
    [
      "registration_refused",
      () => unavailable("registration_refused"),
      "auth.acme.internal refused to register the hub.",
    ],
    [
      "unreachable",
      () => unavailable("unreachable"),
      "The hub couldn't reach auth.acme.internal.",
    ],
    [
      "unreachable, with no issuer",
      () => unavailable("unreachable", "No.", {}),
      "The hub couldn't reach the server's authorization server.",
    ],
    [
      "mcp_unreachable",
      () =>
        problem(502, "mcp_unreachable", "It didn't answer within 10 seconds", {
          reason: "timeout",
        }),
      "The hub couldn't reach mailer.acme.internal: It didn't answer within 10 seconds.",
    ],
    [
      "not_serving_token",
      () => problem(409, "not_serving_token", "Not serving."),
      "This token no longer calls mailer: the server was paired again or changed.",
    ],
    [
      "another error",
      () => problem(500, "internal", "The database is locked."),
      "Couldn't start the sign-in: The database is locked.",
    ],
  ])("starting fails, %s", async (_, answer, why) => {
    for (const [, stored, ending] of endings) {
      const user = userEvent.setup();
      hub = new FakeHubApi();
      hub.tokens = [mailer(stored), shop];
      hub.consentAnswer = answer();
      await open();
      await openSignIn(user);
      await waitFor(() => {
        expect(alertLine()).toBe(`${why} ${ending}`);
      });
      expect(document.activeElement).toBe(
        within(panel()).getByRole("button", { name: "Try again" }),
      );
      cleanup();
    }
  });

  it('leaves out "use a bearer token" when the row won\'t offer one', async () => {
    const user = userEvent.setup();
    hub.tokens = [
      mailer(
        oauth("needs_consent", {
          at: SET_AT,
          failure: "refused",
          error: "invalid_grant",
        }),
      ),
    ];
    hub.consentAnswer = problem(502, "oauth_unavailable", "No.", {
      reason: "no_registration",
      authorizationServer: "https://auth.acme.internal",
    });
    await open();
    await openSignIn(user);
    await waitFor(() => {
      expect(alertLine()).toBe(
        "auth.acme.internal doesn't let the hub register itself, and the hub can't sign in any other way yet. The current sign-in stays.",
      );
    });
  });

  it("shows hub text as text", async () => {
    const user = userEvent.setup();
    hub.consentAnswer = problem(502, "mcp_unreachable", "<b>bad</b> TLS", {
      reason: "tls",
    });
    await open();
    await openSignIn(user);
    await waitFor(() => {
      expect(alertLine()).toContain("<b>bad</b> TLS.");
    });
  });

  it("409 refetches the tokens and the apps", async () => {
    const user = userEvent.setup();
    hub.consentAnswer = problem(409, "not_serving_token", "Not serving.");
    const { fetch } = await open();
    await within(table()).findByText(MAILER);
    const lists = hub.requests.filter((r) => r === "GET /api/v1/tokens").length;
    await openSignIn(user);
    await waitFor(() => {
      expect(
        hub.requests.filter((r) => r === "GET /api/v1/tokens").length,
      ).toBeGreaterThan(lists);
    });
    expect(fetch.mock.calls.some(([url]) => url === "/api/v1/apps")).toBe(true);
  });

  it("a network failure starting says try again", async () => {
    const user = userEvent.setup();
    hub.consentAnswer = new TypeError("Failed to fetch");
    await open();
    await openSignIn(user);
    await waitFor(() => {
      expect(alertLine()).toBe("Couldn't reach the hub. Try again.");
    });
  });

  it("a network failure reading says try again and refetches the tokens", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    const lists = hub.requests.filter((r) => r === "GET /api/v1/tokens").length;
    hub.consentReadAnswer = new TypeError("Failed to fetch");
    await consentsTopic(rendered);
    await waitFor(() => {
      expect(alertLine()).toBe("Couldn't reach the hub. Try again.");
    });
    await waitFor(() => {
      expect(
        hub.requests.filter((r) => r === "GET /api/v1/tokens").length,
      ).toBeGreaterThan(lists);
    });
  });

  it("a sign-in the hub forgot (404 consent_not_found) has expired", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    hub.consents.clear();
    await consentsTopic(rendered);
    await waitFor(() => {
      expect(alertLine()).toBe(
        "The sign-in wasn't finished in time, or the hub restarted. Nothing was stored.",
      );
    });
  });

  it("Try again starts a new sign-in: the heading, then the new link", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    hub.finish(firstId, failed("denied"));
    await consentsTopic(rendered);
    await within(panel()).findByRole("button", { name: "Try again" });
    hub.consentAnswer = "never";
    await user.click(
      within(panel()).getByRole("button", { name: "Try again" }),
    );
    expect(hub.consentRequests).toHaveLength(2);
    expect(alertLine()).toBe("");
    expect(document.activeElement).toBe(
      within(panel()).getByRole("heading", { level: 3 }),
    );
    expect(
      within(panel()).getByRole("button", { name: "Cancel" }),
    ).toBeTruthy();
  });

  it("Close after a failure focuses the first button", async () => {
    const user = userEvent.setup();
    hub.consentAnswer = problem(500, "internal", "No.");
    await open();
    await openSignIn(user);
    await within(panel()).findByRole("button", { name: "Try again" });
    await user.click(within(panel()).getByRole("button", { name: "Close" }));
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(signInButton());
  });

  it("404 token_not_found closes it, announces and focuses as a revoke does", async () => {
    const user = userEvent.setup();
    hub.consentAnswer = problem(404, "token_not_found", "No such token.");
    await open();
    await openSignIn(user);
    await waitFor(() => {
      expect(queryPanel()).toBeNull();
    });
    expect(status()).toBe(
      "That token is no longer active, so nothing was stored.",
    );
    expect(document.activeElement).toBe(
      within(row("kpl_live_0003…")).getByRole("button", {
        name: /^Revoke token for shop/,
      }),
    );
  });

  it("a 401 shows the sign-in panel", async () => {
    const user = userEvent.setup();
    hub.consentAnswer = problem(401, "unauthenticated", "Sign in again.");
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
    await openSignIn(user);
    await screen.findByLabelText("Operator token");
  });
});

describe("nothing secret stays (spec §8.4)", () => {
  it("the authorization URL is only in the link, and leaves the caches on close", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    const hrefs = [...document.querySelectorAll("a")].filter((a) =>
      a.href.includes(STATE_SENTINEL),
    );
    expect(hrefs).toEqual([link()]);
    expect(document.body.textContent).not.toContain(STATE_SENTINEL);
    expect(rendered.router.state.location.href).not.toContain(STATE_SENTINEL);

    await user.click(within(panel()).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(
        rendered.queryClient
          .getQueryCache()
          .findAll({ queryKey: ["consents"] }),
      ).toEqual([]);
    });
    await waitFor(() => {
      expect(
        JSON.stringify(
          rendered.queryClient
            .getMutationCache()
            .getAll()
            .map((m) => m.state),
        ),
      ).not.toContain(STATE_SENTINEL);
    });
    expect(
      JSON.stringify(
        rendered.queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state),
      ),
    ).not.toContain(STATE_SENTINEL);
    const stored = [localStorage, sessionStorage]
      .flatMap((s) => Object.keys(s).map((k) => s.getItem(k) ?? ""))
      .join(" ");
    expect(stored).not.toContain(STATE_SENTINEL);
    expect(document.body.innerHTML).not.toContain(STATE_SENTINEL);
  });
});

describe("one panel at a time (spec §8.3)", () => {
  it("opening the bearer panel needs the sign-in closed: both buttons go", async () => {
    const user = userEvent.setup();
    await open();
    await ready(user);
    expect(lineButtons()).toEqual([]);
    await user.click(within(panel()).getByRole("button", { name: "Close" }));
    expect(lineButtons()).toEqual(["Sign in with OAuth", "Set bearer token"]);
  });

  it("Revoke on the same row closes it", async () => {
    const user = userEvent.setup();
    await open();
    await ready(user);
    await user.click(
      within(row(MAILER)).getByRole("button", { name: /^Revoke token for/ }),
    );
    expect(queryPanel()).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" }),
    );
  });
});

describe("Revoke with an OAuth sign-in (spec §8.6)", () => {
  it("says the sign-in is deleted and the authorization server is asked, then the line says so", async () => {
    const user = userEvent.setup();
    hub.tokens = [mailer(oauth()), shop];
    await open();
    await within(table()).findByText(MAILER);
    await user.click(
      within(row(MAILER)).getByRole("button", { name: /^Revoke token for/ }),
    );
    const confirm = lineOf(MAILER).nextElementSibling as HTMLElement;
    expect(confirm.textContent).toContain(`Revoke mailer's token ${MAILER}?`);
    expect(confirm.textContent).toContain(
      "The hub stops calling mailer's tools from the next call, and deletes its OAuth sign-in for mailer. It also asks auth.acme.internal to revoke that access. To connect it again, pair the server with koopla pair --mcp and sign in again.",
    );
    const host = within(confirm).getByText("auth.acme.internal");
    expect(host.tagName).toBe("BDI");
    expect(host.className).toContain("font-mono");
    expect(host.className).toContain("text-11-5");
    await user.click(screen.getByRole("button", { name: "Revoke token" }));
    await waitFor(() => {
      expect(status()).toBe(
        "Token for mailer revoked, and its OAuth sign-in deleted.",
      );
    });
    expect(lineOf(MAILER).textContent).toBe("OAuth sign-in deleted");
    expect(
      within(lineOf(MAILER)).getByText("OAuth sign-in deleted").className,
    ).toContain("text-text-subtle");
    expect(within(lineOf(MAILER)).queryByRole("button")).toBeNull();
  });
});

describe("a sign-in closed while pending, then opened again (spec §8.3)", () => {
  it("is announced once, by the open panel", async () => {
    const user = userEvent.setup();
    const rendered = await open();
    await ready(user);
    await user.click(within(panel()).getByRole("button", { name: "Close" }));
    await user.click(signInButton());
    await within(panel()).findByRole("link");
    const region = screen.getAllByRole("status").at(-1);
    if (region === undefined) throw new Error("no live region");
    let said = 0;
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n.textContent === "Signed in to mailer with OAuth.") said++;
    }).observe(region, { childList: true, subtree: true });
    hub.finish("cs_0000000000000002", {
      state: "done",
      reason: null,
      error: null,
    });
    await consentsTopic(rendered);
    await within(panel()).findByRole("heading", {
      name: "Signed in to mailer with OAuth",
    });
    await act(() =>
      rendered.queryClient.invalidateQueries({ queryKey: queryKeys.tokens }),
    );
    expect(said).toBe(1);
  });
});
