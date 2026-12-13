// /oauth/result (design/specs/dashboard-oauth-result.md, ADR-0034 §5, §13):
// the public page the hub's OAuth callback sends the browser to. It reads
// only its query, calls no API, opens no stream and sits outside the shell.
import manifestSchema from "@koopla/spec/manifest.schema.json" with { type: "json" };
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_ID,
  APP_ID_MAX,
  oauthResultSearch,
} from "../src/pages/oauth-result/search.js";
import { renderDashboard, signedOut } from "./render.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DONE =
  "You can close this tab. The terminal or the dashboard where you started shows the result too.";
const AGAIN =
  "Close this tab, and start again from the terminal or the dashboard. The terminal shows what went wrong too.";
const UNKNOWN =
  "Check the terminal or the dashboard where you started the sign-in.";

const visit = (query: string, status = {}) =>
  renderDashboard({ path: `/oauth/result${query}`, status });

const heading = () => screen.getByRole("heading", { level: 1 });
const texts = () =>
  [...screen.getByRole("main").querySelectorAll("p")].map((p) => p.textContent);

interface Row {
  query: string;
  title: string;
  heading: string;
  body: string;
  next: string;
}

const generic = {
  title: "Sign-in · Koopla",
  heading: "Nothing to show",
  body: "This page shows how a sign-in to an MCP server ended, and this link doesn't say.",
  next: UNKNOWN,
};

/** Spec §3, each row with app=mailer and without an app. */
const ROWS: [string, Row, Row][] = [
  [
    "connected",
    {
      query: "?outcome=connected&app=mailer",
      title: "Signed in · Koopla",
      heading: "Signed in. mailer is connected.",
      body: "The hub can now call mailer's tools with the access you allowed.",
      next: DONE,
    },
    {
      query: "?outcome=connected",
      title: "Signed in · Koopla",
      heading: "Signed in. The server is connected.",
      body: "The hub can now call the server's tools with the access you allowed.",
      next: DONE,
    },
  ],
  [
    "denied",
    {
      query: "?outcome=failed&reason=denied&app=mailer",
      title: "Access denied · Koopla",
      heading: "Access wasn't allowed",
      body: "You denied access, so the hub didn't connect to mailer. Nothing changed.",
      next: AGAIN,
    },
    {
      query: "?outcome=failed&reason=denied",
      title: "Access denied · Koopla",
      heading: "Access wasn't allowed",
      body: "You denied access, so the hub didn't connect to the server. Nothing changed.",
      next: AGAIN,
    },
  ],
  [
    "refused",
    {
      query: "?outcome=failed&reason=refused&app=mailer",
      title: "Sign-in refused · Koopla",
      heading: "The sign-in was refused",
      body: "mailer's authorization server refused the sign-in. Nothing changed.",
      next: AGAIN,
    },
    {
      query: "?outcome=failed&reason=refused",
      title: "Sign-in refused · Koopla",
      heading: "The sign-in was refused",
      body: "The server's authorization server refused the sign-in. Nothing changed.",
      next: AGAIN,
    },
  ],
  [
    "token_request_failed",
    {
      query: "?outcome=failed&reason=token_request_failed&app=mailer",
      title: "Sign-in failed · Koopla",
      heading: "The sign-in didn't finish",
      body: "mailer's authorization server didn't give the hub a token after you signed in. Nothing changed.",
      next: AGAIN,
    },
    {
      query: "?outcome=failed&reason=token_request_failed",
      title: "Sign-in failed · Koopla",
      heading: "The sign-in didn't finish",
      body: "The server's authorization server didn't give the hub a token after you signed in. Nothing changed.",
      next: AGAIN,
    },
  ],
  [
    "tools_unlisted",
    {
      query: "?outcome=failed&reason=tools_unlisted&app=mailer",
      title: "Sign-in failed · Koopla",
      heading: "mailer didn't accept the sign-in",
      body: "The hub signed in, but mailer didn't list its tools with that access. Check that the account you signed in with can use them. Nothing changed.",
      next: AGAIN,
    },
    {
      query: "?outcome=failed&reason=tools_unlisted",
      title: "Sign-in failed · Koopla",
      heading: "The server didn't accept the sign-in",
      body: "The hub signed in, but the server didn't list its tools with that access. Check that the account you signed in with can use them. Nothing changed.",
      next: AGAIN,
    },
  ],
  [
    "expired",
    {
      query: "?outcome=failed&reason=expired&app=mailer",
      title: "Sign-in expired · Koopla",
      heading: "This sign-in has expired",
      body: "A sign-in lasts 10 minutes, and ends if the hub restarts. Nothing changed.",
      next: AGAIN,
    },
    {
      query: "?outcome=failed&reason=expired",
      title: "Sign-in expired · Koopla",
      heading: "This sign-in has expired",
      body: "A sign-in lasts 10 minutes, and ends if the hub restarts. Nothing changed.",
      next: AGAIN,
    },
  ],
];

const expectRow = (row: Omit<Row, "query">) => {
  expect(heading().textContent).toBe(
    row.title.startsWith("Signed in") ? `✓${row.heading}` : row.heading,
  );
  expect(texts()).toEqual([row.body, row.next]);
  expect(document.title).toBe(row.title);
};

describe("the copy, per outcome (spec §3)", () => {
  it.each(
    ROWS.flatMap(([name, withApp, without]) => [
      [`${name} with an app`, withApp],
      [`${name} without one`, without],
    ]),
  )("%s", async (_, row) => {
    await visit(row.query);
    expectRow(row);
  });

  it("writes the app id in font-mono 13px inside bdi in the body", async () => {
    await visit("?outcome=failed&reason=denied&app=mailer");
    const id = within(screen.getByRole("main")).getAllByText("mailer");
    expect(id.map((el) => el.tagName)).toEqual(["BDI"]);
    expect(id[0]?.className).toContain("font-mono");
    expect(id[0]?.className).toContain("text-13");
    expect(id[0]?.className).toContain("text-text-primary");
  });

  it("marks connected with ✓ and a failure with the info icon, both hidden", async () => {
    await visit("?outcome=connected&app=mailer");
    const check = within(heading()).getByText("✓");
    expect(check.getAttribute("aria-hidden")).toBe("true");
    expect(check.className).toContain("text-accent-fg");
    cleanup();
    await visit("?outcome=failed&reason=denied");
    const icon = heading().querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.parentElement?.className).toContain("text-status-warning");
    cleanup();
    await visit("?outcome=what");
    expect(heading().querySelector("svg")).toBeNull();
    expect(heading().textContent).toBe("Nothing to show");
  });
});

describe("what it reads (spec §1)", () => {
  it.each([
    ["no query", ""],
    ["an unknown outcome", "?outcome=what&app=mailer"],
    ["failed without a reason", "?outcome=failed&app=mailer"],
    ["failed with an unknown reason", "?outcome=failed&reason=nope&app=mailer"],
    ["a reason without an outcome", "?reason=denied&app=mailer"],
  ])("%s: the generic page, naming nothing", async (_, query) => {
    await visit(query);
    expectRow(generic);
    expect(document.body.textContent).not.toContain("mailer");
  });

  it.each([
    ["a path", "../x"],
    ["markup", "<b>"],
    ["300 characters", `a${"b".repeat(299)}`],
    ["64 characters", `a${"b".repeat(63)}`],
    ["upper case", "Mailer"],
    ["a leading digit", "1mailer"],
    ["a trailing hyphen", "mailer-"],
  ])(
    "an app id that fails the pattern (%s) is treated as missing",
    async (_, id) => {
      await visit(`?outcome=connected&app=${encodeURIComponent(id)}`);
      expect(heading().textContent).toBe(
        "✓Signed in. The server is connected.",
      );
      expect(document.body.innerHTML).not.toContain(
        id.replace("<", "&lt;").replace(">", "&gt;"),
      );
    },
  );

  it("takes an app id of 63 characters", async () => {
    const id = `a${"b".repeat(62)}`;
    await visit(`?outcome=connected&app=${id}`);
    expect(heading().textContent).toBe(`✓Signed in. ${id} is connected.`);
  });

  it("ignores extra parameters, the code and the state included", async () => {
    await visit(
      "?outcome=connected&app=mailer&code=sentinel-code&state=sentinel-state&detail=%3Cscript%3E",
    );
    expect(heading().textContent).toBe("✓Signed in. mailer is connected.");
    expect(document.body.innerHTML).not.toContain("sentinel");
    expect(document.body.innerHTML).not.toContain("script");
  });

  it("keeps only values from the closed sets and the pattern", () => {
    expect(
      oauthResultSearch({
        outcome: "failed",
        reason: "denied",
        app: "mailer",
        extra: "x",
      }),
    ).toEqual({ outcome: "failed", reason: "denied", app: "mailer" });
    expect(
      oauthResultSearch({ outcome: 1, reason: ["denied"], app: { a: 1 } }),
    ).toEqual({ outcome: undefined, reason: undefined, app: undefined });
  });

  it("checks app ids with manifest.schema.json's appId", () => {
    const appId = (
      manifestSchema as unknown as {
        $defs: { appId: { pattern: string; maxLength: number } };
      }
    ).$defs.appId;
    expect(APP_ID.source).toBe(appId.pattern);
    expect(APP_ID_MAX).toBe(appId.maxLength);
  });
});

describe("outside the shell and the sign-in gate (spec §1, §2)", () => {
  it("calls no API and opens no stream", async () => {
    const { fetch, live } = await visit("?outcome=connected&app=mailer");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetch).not.toHaveBeenCalled();
    expect(live.start).not.toHaveBeenCalled();
  });

  it("has no sidebar, nav, hub card or palette: a header with the logo, then main", async () => {
    await visit("?outcome=connected");
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByText("Hub online")).toBeNull();
    const banner = screen.getByRole("banner");
    expect(banner.textContent).toBe("koopla");
    expect(banner.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows even when signed out", async () => {
    await visit("?outcome=failed&reason=expired", signedOut);
    expect(heading().textContent).toBe("This sign-in has expired");
    expect(screen.queryByLabelText("Operator token")).toBeNull();
  });

  it("leaves focus on the document", async () => {
    await visit("?outcome=connected&app=mailer");
    expect(document.activeElement).toBe(document.body);
    expect(heading().hasAttribute("tabindex")).toBe(false);
  });

  it("the shell still opens the stream on every other page", async () => {
    const { live } = await renderDashboard({ path: "/" });
    expect(live.start).toHaveBeenCalled();
  });
});
