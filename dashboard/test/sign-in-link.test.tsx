// A one-time sign-in link in the URL's fragment (ADR-0036 §9): the whole
// dashboard, started as main.tsx starts it, with its real connection and a
// fake hub behind fetch.
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signInLinkRefused } from "../src/shell/SignIn.js";
import { takeSignInLink } from "../src/live/signInLink.js";
import { startDashboard } from "../src/start.js";

Element.prototype.scrollIntoView = vi.fn();

const LINK = `kpl_link_${"0123456789abcdef".repeat(4)}`;
const hub = {
  name: "hub.local",
  version: "0.1.0",
  health: { status: "ok", checks: [] },
};

const problem = (status: number, code: string): Response =>
  new Response(JSON.stringify({ title: "x", status, code }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });

/** A stream that sends the hub message and stays open. */
const stream = (): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ type: "hub", hub })}\n\n`,
          ),
        );
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );

interface Sent {
  method: string;
  url: string;
  authorization: string | null;
  /** The page's URL when the request was sent. */
  href: string;
}

/**
 * A hub that serves the stream to a browser with a session. sessionAnswer is
 * how POST /api/v1/session answers; signedIn is whether the browser already
 * holds a session cookie. Every other read never answers.
 */
function fakeHub({
  sessionAnswer = 204,
  signedIn = false,
}: { sessionAnswer?: 204 | 401; signedIn?: boolean } = {}) {
  const requests: Sent[] = [];
  let session = signedIn;
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    // The dashboard requests paths only.
    const method = init?.method ?? "GET";
    requests.push({
      method,
      url,
      authorization: new Headers(init?.headers).get("Authorization"),
      href: window.location.href,
    });
    if (method === "POST" && url === "/api/v1/session") {
      if (sessionAnswer === 401)
        return Promise.resolve(problem(401, "unauthenticated"));
      session = true;
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (!session) return Promise.resolve(problem(401, "unauthenticated"));
    if (url === "/api/v1/stream") return Promise.resolve(stream());
    return new Promise<Response>(() => undefined);
  });
  vi.stubGlobal("fetch", fetch);
  return { requests };
}

let root: HTMLElement;
let stop: (() => void) | undefined;

/** A history.replaceState call, and what had happened before it. */
interface Replace {
  url: string | URL | null | undefined;
  rendered: boolean;
  requests: number;
}

/**
 * Opens the dashboard at url, as a browser following a link would, and
 * records every history.replaceState call (the router makes its own).
 */
function open(url: string, requests: readonly Sent[]): Replace[] {
  window.history.replaceState(null, "", url);
  const replaces: Replace[] = [];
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
  return replaces;
}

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("a sign-in link", () => {
  it("is removed from the URL before any request or render", async () => {
    const { requests } = fakeHub();
    const replaces = open(`/apps/budget#sign-in=${LINK}`, requests);
    expect(replaces[0]).toEqual({
      url: "/apps/budget",
      rendered: false,
      requests: 0,
    });
    expect(window.location.hash).toBe("");
    await screen.findByRole("heading", { level: 1, name: "Apps" });
    expect(requests.length).toBeGreaterThan(0);
    for (const r of requests) expect(r.href).not.toContain("#");
    expect(document.body.innerHTML).not.toContain(LINK);
  });

  it("creates a session, then renders the page the URL names", async () => {
    const { requests } = fakeHub();
    open(`/events?event=evt_01#sign-in=${LINK}`, requests);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Events" }),
    ).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe(
      "/events?event=evt_01",
    );
    // The link is posted before anything else, so every request, the
    // stream the shell opens included, carries the new cookie.
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "/api/v1/session",
      authorization: `Bearer ${LINK}`,
    });
    await waitFor(() => {
      expect(
        requests.findIndex((r) => r.url === "/api/v1/stream"),
      ).toBeGreaterThan(0);
    });
    expect(requests.filter((r) => r.url === "/api/v1/session")).toHaveLength(1);
    expect(
      screen.getByRole("group", { name: /^hub\.local, online/ }),
    ).toBeTruthy();
  });

  it("refused, shows the sign-in panel with its error line, at the same URL", async () => {
    const { requests } = fakeHub({ sessionAnswer: 401 });
    open(`/rules?rule=invoice-on-order#sign-in=${LINK}`, requests);
    const form = await screen.findByRole("form", { name: "Sign in" });
    expect(within(form).getByRole("alert").textContent).toBe(signInLinkRefused);
    const field = screen.getByLabelText("Operator token");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(window.location.pathname + window.location.search).toBe(
      "/rules?rule=invoice-on-order",
    );
    expect(window.location.hash).toBe("");
    expect(document.body.innerHTML).not.toContain(LINK);
  });

  it("refused in a browser that already has a session, shows the page", async () => {
    const { requests } = fakeHub({ sessionAnswer: 401, signedIn: true });
    open(`/apps/budget#sign-in=${LINK}`, requests);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Apps" }),
    ).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Sign in" })).toBeNull();
  });
});

describe("without a sign-in link", () => {
  it("leaves the URL alone and signs in with the session it has", async () => {
    const { requests } = fakeHub({ signedIn: true });
    open("/apps/budget?q=shop", requests);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Apps" }),
    ).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe(
      "/apps/budget?q=shop",
    );
    await waitFor(() => {
      expect(requests.some((r) => r.url === "/api/v1/stream")).toBe(true);
    });
    expect(requests.some((r) => r.url === "/api/v1/session")).toBe(false);
  });

  it("shows the panel with no error line when there is no session", async () => {
    const { requests } = fakeHub();
    open("/", requests);
    const form = await screen.findByRole("form", { name: "Sign in" });
    expect(within(form).queryByRole("alert")).toBeNull();
  });

  it("keeps any other fragment", async () => {
    const { requests } = fakeHub({ signedIn: true });
    open("/events#main", requests);
    await screen.findByRole("heading", { level: 1, name: "Events" });
    expect(window.location.hash).toBe("#main");
    expect(requests.some((r) => r.url === "/api/v1/session")).toBe(false);
  });
});

describe("takeSignInLink", () => {
  const take = (url: string) => {
    window.history.replaceState(null, "", url);
    return takeSignInLink(window.location, window.history);
  };

  it("returns the secret and keeps the path and query", () => {
    expect(take(`/apps/budget?view=table#sign-in=${LINK}`)).toBe(LINK);
    expect(window.location.href).toBe(
      `${window.location.origin}/apps/budget?view=table`,
    );
  });

  it("leaves every other fragment alone", () => {
    for (const hash of [
      "#main",
      "#sign-in=",
      "#sign-in=kpl_op_0123",
      `#other=${LINK}`,
      `#sign-in=${LINK}&x=1`,
    ]) {
      expect(take(`/events${hash}`)).toBeUndefined();
      expect(window.location.hash).toBe(hash);
    }
  });
});
