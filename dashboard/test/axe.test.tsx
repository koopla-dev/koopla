// axe-core on the shell in both themes (ADR-0008 §10). jsdom computes no
// styles, so colour contrast is checked by design/test/themes.test.ts here,
// and in a real browser by the e2e script.
import type { App, ServerCredential } from "@koopla/spec/types";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detailOf,
  event,
  pausedDelivery,
  retryingDelivery,
  schemaMismatch,
  stats,
} from "./events-data.js";
import {
  ciToken,
  FakeEventsApi,
  FakeHubApi,
  mcpSync,
  problem,
  token,
} from "./hub-api.js";
import { withViewport } from "./layout.js";
import { app, renderDashboard, signedOut } from "./render.js";
import { anApp, iso, MIN, NOW, someTraffic, trafficOf } from "./data.js";

Element.prototype.scrollIntoView = vi.fn();
withViewport();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset["theme"];
});

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

describe.each(["light", "dark"])("in the %s theme", (theme) => {
  it("has no violations on a page with the banner shown", async () => {
    document.documentElement.dataset["theme"] = theme;
    const { live } = await renderDashboard({ apps: [app("invoicer")] });
    live.set({ phase: "lost", lastReceivedAt: Date.now() });
    expect(await violations()).toEqual([]);
  });

  it("has no violations with the palette open", async () => {
    document.documentElement.dataset["theme"] = theme;
    const user = userEvent.setup();
    await renderDashboard({
      apps: [app("invoicer"), app("notes", "websocket", "offline")],
    });
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog");
    expect(await violations()).toEqual([]);
  });

  it.each([
    ["Overview at 8 apps", "/", 8],
    ["Overview at 12 apps in groups", "/", 12],
    ["Overview with no apps", "/", 0],
    ["Apps, Focus", "/apps", 8],
    ["Apps, Table with pairing open", "/apps?view=table&pair=true", 12],
  ])("has no violations on %s", async (_, path, n) => {
    document.documentElement.dataset["theme"] = theme;
    const apps = Array.from({ length: n }, (_, i) =>
      anApp(`app-${String(i)}`, {
        ...(n > 8 && { group: i % 2 ? "Finance" : "Sales" }),
        ...(i === 1 && {
          presence: { status: "offline" as const, lastSeenAt: iso(NOW - MIN) },
        }),
      }),
    );
    await renderDashboard({
      path,
      apps,
      traffic: trafficOf(
        apps.map((a, i) =>
          someTraffic(a.app, { failingCalls: i === 2 ? 2 : 0 }),
        ),
      ),
      tokens: apps.map((a) =>
        token(a.app, {
          scopes: ["events:publish", "actions:serve", "calls:read"],
        }),
      ),
    });
    expect(await violations()).toEqual([]);
  });

  it.each([
    ["at 8 apps, with the contract box", 8],
    ["at 12 apps, with the Needs attention row", 12],
  ])(
    "has no violations on Overview with a failing contract %s (ADR-0022 §10)",
    async (_, n) => {
      document.documentElement.dataset["theme"] = theme;
      const apps = Array.from({ length: n }, (_, i) =>
        anApp(`app-${String(i)}`, {
          ...(n > 8 && { group: i % 2 ? "Finance" : "Sales" }),
          ...(i === 0 && {
            contract: {
              version: "3.1.0",
              against: "3.0.2",
              breaking: 4,
              paused: ["expenses-to-budget", "invoice-to-budget"],
            },
          }),
        }),
      );
      await renderDashboard({
        apps,
        traffic: trafficOf(apps.map((a) => someTraffic(a.app))),
        tokens: [],
      });
      await screen.findByText(
        n > 8
          ? "app-0 contract v3.1.0 is breaking"
          : "✕ Contract v3.1.0 has 4 breaking changes",
      );
      expect(await violations()).toEqual([]);
    },
  );

  it("has no violations on the not-found page", async () => {
    document.documentElement.dataset["theme"] = theme;
    await renderDashboard({ path: "/nope" });
    expect(await violations()).toEqual([]);
  });

  it("has no violations on the sign-in panel, by default and with an error", async () => {
    document.documentElement.dataset["theme"] = theme;
    const user = userEvent.setup();
    await renderDashboard({ status: signedOut });
    expect(await violations()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await violations()).toEqual([]);
  });

  it("has no violations with the signed-out notice", async () => {
    document.documentElement.dataset["theme"] = theme;
    const { live } = await renderDashboard();
    live.set({ phase: "signedOut", sessionEnded: true });
    expect(await violations()).toEqual([]);
  });

  describe("on Settings › Pairing and tokens", () => {
    const settings = async (hub: FakeHubApi) => {
      document.documentElement.dataset["theme"] = theme;
      await renderDashboard({ path: "/settings/pairing", api: hub.handle });
    };

    it("has no violations with no code and a token list", async () => {
      const hub = new FakeHubApi();
      hub.tokens = [token("invoicer"), token("notes", {}, 2)];
      await settings(hub);
      await screen.findByText("invoicer");
      expect(await violations()).toEqual([]);
    });

    it("has no violations with an active code", async () => {
      const user = userEvent.setup();
      const hub = new FakeHubApi();
      hub.tokens = [token("invoicer")];
      await settings(hub);
      await user.click(
        screen.getByRole("button", { name: "Create pairing code" }),
      );
      await screen.findByText("KPL-7Q4-M2X");
      expect(await violations()).toEqual([]);
    });

    it("has no violations with the confirmation row open", async () => {
      const user = userEvent.setup();
      const hub = new FakeHubApi();
      hub.tokens = [token("invoicer")];
      await settings(hub);
      await user.click(
        await screen.findByRole("button", { name: /^Revoke token for/ }),
      );
      await screen.findByRole("button", { name: "Cancel" });
      expect(await violations()).toEqual([]);
    });

    it("has no violations with no tokens", async () => {
      await settings(new FakeHubApi());
      await screen.findByText("No apps paired yet");
      expect(await violations()).toEqual([]);
    });

    it("has no violations when the list fails", async () => {
      const hub = new FakeHubApi();
      hub.tokensAnswer = problem(403, "forbidden", "Only the operator.");
      await settings(hub);
      await screen.findByText("Couldn't load app tokens.");
      expect(await violations()).toEqual([]);
    });

    describe("with the CI token panel (BORG-482 spec §5)", () => {
      const withPanel = async (
        apps: App[] | Error | "loading",
        hub = new FakeHubApi(),
      ) => {
        const user = userEvent.setup();
        hub.apps = ["budget", "notes"];
        hub.tokens = [token("budget", {}, 1), ciToken("notes", 0x1).token];
        document.documentElement.dataset["theme"] = theme;
        await renderDashboard({
          path: "/settings/pairing",
          api: hub.handle,
          apps,
        });
        await user.click(
          await screen.findByRole("button", { name: "Create CI token" }),
        );
        return user;
      };
      const panel = () => screen.getByRole("region", { name: /CI token/ });

      it("has no violations choosing an app, and with its error", async () => {
        const user = await withPanel([app("budget"), app("notes")]);
        expect(await violations()).toEqual([]);
        await user.click(
          within(panel()).getByRole("button", { name: "Create token" }),
        );
        await within(panel()).findByText("Choose an app first.");
        expect(await violations()).toEqual([]);
      });

      it("has no violations with the secret shown", async () => {
        const user = await withPanel([app("budget"), app("notes")]);
        await user.selectOptions(
          within(panel()).getByRole("combobox", { name: "App" }),
          "budget",
        );
        await user.click(
          within(panel()).getByRole("button", { name: "Create token" }),
        );
        await within(panel()).findByRole("button", { name: "Copy secret" });
        expect(await violations()).toEqual([]);
      });

      it("has no violations with a CI token's confirmation row", async () => {
        const user = userEvent.setup();
        const hub = new FakeHubApi();
        hub.tokens = [ciToken("notes", 0x1).token];
        await settings(hub);
        await user.click(
          await screen.findByRole("button", { name: /^Revoke CI token for/ }),
        );
        await screen.findByRole("button", { name: "Cancel" });
        expect(await violations()).toEqual([]);
      });

      it("has no violations while the apps load, fail or are none", async () => {
        await withPanel("loading");
        expect(await violations()).toEqual([]);
        cleanup();
        await withPanel(new Error("down"));
        await within(panel()).findByText(
          "Couldn't load the apps.",
          {},
          { timeout: 3000 },
        );
        expect(await violations()).toEqual([]);
        cleanup();
        await withPanel([]);
        await within(panel()).findByText(/^No apps yet/);
        expect(await violations()).toEqual([]);
      });
    });
    describe("with an MCP server's bearer token (credential spec §6)", () => {
      const URL = "https://mailer.acme.internal/mcp";
      const mailerApp: App = {
        ...app("mailer", "mcp"),
        transport: { kind: "mcp", url: URL },
      };
      const stored = (
        state: "ok" | "unreadable" | "other_origin",
      ): ServerCredential => ({
        kind: "bearer",
        origin:
          state === "other_origin"
            ? "https://old.acme.internal"
            : "https://mailer.acme.internal",
        setAt: "2026-12-12T10:00:00.000Z",
        state,
      });
      const mailer = (serverCredential: ServerCredential | null) =>
        token(
          "mailer",
          { scopes: ["actions:serve"], serverCredential },
          0xc1a8,
        );
      const withLine = async (
        serverCredential: ServerCredential | null,
        hub = new FakeHubApi(),
      ) => {
        hub.tokens = [token("budget", {}, 1), mailer(serverCredential)];
        document.documentElement.dataset["theme"] = theme;
        await renderDashboard({
          path: "/settings/pairing",
          api: hub.handle,
          apps: [app("budget"), mailerApp],
        });
        await screen.findByText("kpl_live_c1a8…");
        return hub;
      };
      const credentialButton = () =>
        screen.getByRole("button", { name: /bearer token for mailer$/ });
      const panel = () =>
        screen.getByRole("region", { name: /^Bearer token for mailer/ });
      const save = async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(within(panel()).getByLabelText("Bearer token"));
        await user.paste("sk_live_axe");
        await user.click(
          within(panel()).getByRole("button", { name: "Save token" }),
        );
      };

      it.each([
        null,
        stored("ok"),
        stored("unreadable"),
        stored("other_origin"),
      ])(
        "has no violations with the line and its open panel: %j",
        async (credential) => {
          const user = userEvent.setup();
          await withLine(credential);
          expect(await violations()).toEqual([]);
          await user.click(credentialButton());
          expect(await violations()).toEqual([]);
          await user.click(
            within(panel()).getByRole("button", { name: "Save token" }),
          );
          await within(panel()).findByText("Paste the bearer token first.");
          expect(await violations()).toEqual([]);
        },
      );

      it("has no violations while checking and after a failure", async () => {
        const user = userEvent.setup();
        const hub = new FakeHubApi();
        hub.credentialAnswer = "never";
        await withLine(null, hub);
        await user.click(credentialButton());
        await save(user);
        await within(panel()).findByText("Checking it with", { exact: false });
        expect(await violations()).toEqual([]);
        cleanup();

        const failing = new FakeHubApi();
        failing.credentialAnswer = problem(
          502,
          "mcp_unreachable",
          "It answered 401.",
          { reason: "authorization_refused" },
        );
        await withLine(stored("ok"), failing);
        await user.click(credentialButton());
        await save(user);
        await within(panel()).findByText(/refused this token/);
        expect(await violations()).toEqual([]);
      });

      it("has no violations saved with a paused rule", async () => {
        const user = userEvent.setup();
        const hub = new FakeHubApi();
        hub.credentialSync = mcpSync("mailer", {
          outcome: "published",
          version: "2.0.0",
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
        await withLine(null, hub);
        await user.click(credentialButton());
        await save(user);
        await within(panel()).findByRole("button", { name: "Done" });
        expect(await violations()).toEqual([]);
      });

      it("has no violations confirming a revoke, and with the line deleted", async () => {
        const user = userEvent.setup();
        await withLine(stored("ok"));
        await user.click(
          screen.getByRole("button", { name: /^Revoke token for mailer/ }),
        );
        await screen.findByRole("button", { name: "Cancel" });
        expect(await violations()).toEqual([]);
        await user.click(screen.getByRole("button", { name: "Revoke token" }));
        await screen.findByText("Bearer token deleted");
        expect(await violations()).toEqual([]);
      });
    });
  });

  describe("with an MCP server's OAuth sign-in (credential spec §8.7)", () => {
    const mailerApp: App = {
      ...app("mailer", "mcp"),
      transport: { kind: "mcp", url: "https://mailer.acme.internal/mcp" },
    };
    const SET_AT = "2026-12-12T10:00:00.000Z";
    const grant = (
      state: ServerCredential["state"],
      refreshFailure: ServerCredential["refreshFailure"] = null,
    ): ServerCredential => ({
      kind: "oauth",
      origin:
        state === "other_origin"
          ? "https://old.acme.internal"
          : "https://mailer.acme.internal",
      setAt: SET_AT,
      state,
      issuer: "https://auth.acme.internal",
      expiresAt: null,
      refreshFailure,
    });
    const withLine = async (
      serverCredential: ServerCredential | null,
      hub = new FakeHubApi(),
    ) => {
      hub.tokens = [
        token(
          "mailer",
          { scopes: ["actions:serve"], serverCredential },
          0xc1a8,
        ),
      ];
      document.documentElement.dataset["theme"] = theme;
      const rendered = await renderDashboard({
        path: "/settings/pairing",
        api: hub.handle,
        apps: [mailerApp],
      });
      await screen.findByText("kpl_live_c1a8…");
      return { hub, rendered };
    };
    const panel = () => screen.getByRole("region", { name: /Sign(ed)? in to/ });
    const signIn = () =>
      screen.getByRole("button", { name: /^Sign in (with OAuth|again) for/ });

    it.each([
      grant("ok"),
      grant("ok", { at: SET_AT, failure: "unreachable", error: null }),
      grant("needs_consent", {
        at: SET_AT,
        failure: "refused",
        error: "invalid_grant",
      }),
      grant("needs_consent", {
        at: SET_AT,
        failure: "no_refresh_token",
        error: null,
      }),
      grant("unreadable"),
      grant("other_origin"),
    ])("has no violations on the line: %j", async (credential) => {
      await withLine(credential);
      expect(await violations()).toEqual([]);
    });

    it("has no violations starting, ready with the address note, waiting and done", async () => {
      const user = userEvent.setup();
      const hub = new FakeHubApi();
      hub.consentAnswer = "never";
      await withLine(null, hub);
      await user.click(signIn());
      expect(await violations()).toEqual([]);
      cleanup();

      const ready = new FakeHubApi();
      ready.consentPatch = {
        redirectUri: "http://127.0.0.1:7400/api/v1/oauth/callback",
      };
      const { rendered } = await withLine(grant("ok"), ready);
      await user.click(signIn());
      await within(panel()).findByRole("link");
      await within(panel()).findByText(/^After the sign-in/);
      window.dispatchEvent(new Event("blur"));
      await within(panel()).findByText(/^Waiting for you/);
      expect(await violations()).toEqual([]);

      ready.finish("cs_0000000000000001", {
        state: "done",
        reason: null,
        error: null,
      });
      await rendered.queryClient.invalidateQueries({ queryKey: ["consents"] });
      await within(panel()).findByRole("button", { name: "Done" });
      expect(await violations()).toEqual([]);
    });

    it("has no violations failed, confirming a revoke, and with the line deleted", async () => {
      const user = userEvent.setup();
      const hub = new FakeHubApi();
      hub.consentAnswer = problem(502, "oauth_unavailable", "No.", {
        reason: "no_registration",
        authorizationServer: "https://auth.acme.internal",
      });
      await withLine(grant("ok"), hub);
      await user.click(signIn());
      await within(panel()).findByRole("button", { name: "Try again" });
      expect(await violations()).toEqual([]);
      await user.click(within(panel()).getByRole("button", { name: "Close" }));
      await user.click(
        screen.getByRole("button", { name: /^Revoke token for mailer/ }),
      );
      await screen.findByRole("button", { name: "Cancel" });
      expect(await violations()).toEqual([]);
      await user.click(screen.getByRole("button", { name: "Revoke token" }));
      await screen.findByText("OAuth sign-in deleted");
      expect(await violations()).toEqual([]);
    });
  });

  describe("on /oauth/result (result spec §4)", () => {
    it.each([
      "?outcome=connected&app=mailer",
      "?outcome=connected",
      "?outcome=failed&reason=denied&app=mailer",
      "?outcome=failed&reason=refused",
      "?outcome=failed&reason=token_request_failed&app=mailer",
      "?outcome=failed&reason=tools_unlisted&app=mailer",
      "?outcome=failed&reason=expired",
      "?outcome=what",
    ])("has no violations at %s", async (query) => {
      document.documentElement.dataset["theme"] = theme;
      await renderDashboard({ path: `/oauth/result${query}` });
      expect(await violations()).toEqual([]);
    });
  });

  describe("on Events (spec §6)", () => {
    /** A delivered event, a failed one and a retrying one. */
    const board = () => {
      const hub = new FakeEventsApi();
      hub.stats = stats();
      hub.events = [
        event(1),
        event(2, {
          app: "invoicer",
          event: "invoice.created",
          status: "failed",
          deliveries: [schemaMismatch()],
        }),
        event(3, {
          app: "notes",
          event: "entry.saved",
          status: "retrying",
          deliveries: [retryingDelivery()],
        }),
      ];
      for (const e of hub.events) hub.details.set(e.id, detailOf(e));
      return hub;
    };
    const events = async (hub: FakeEventsApi, path = "/events") => {
      document.documentElement.dataset["theme"] = theme;
      return renderDashboard({ path, api: hub.handle });
    };

    it("has no violations with a failed event selected", async () => {
      const hub = board();
      await events(hub, `/events?event=${hub.events[1]?.id ?? ""}`);
      await screen.findByRole("region", { name: /^Input sent, / });
      expect(await violations()).toEqual([]);
    });

    it("has no violations with a paused event selected and the Paused chip pressed", async () => {
      const hub = board();
      const paused = event(4, {
        app: "invoicer",
        event: "invoice.created",
        status: "paused",
        deliveries: [pausedDelivery()],
      });
      hub.events = [...hub.events, paused];
      hub.details.set(paused.id, detailOf(paused));
      await events(hub, `/events?status=paused&event=${paused.id}`);
      await screen.findByText("rule paused · held");
      expect(await violations()).toEqual([]);
    });

    it("has no violations while paused with new events", async () => {
      const user = userEvent.setup();
      const { live } = await events(board());
      await screen.findByRole("listbox", { name: "Events" });
      await user.click(screen.getByRole("button", { name: "Live, pause" }));
      live.sendActivity([event(9)]);
      await screen.findByRole("button", { name: "1 new event · Resume" });
      expect(await violations()).toEqual([]);
    });

    it("has no violations with the app filter row and no match", async () => {
      await events(board(), "/events?app=stock&status=problems");
      await screen.findByText("No events match these filters.");
      expect(await violations()).toEqual([]);
    });

    it("has no violations on a hub with no events", async () => {
      await events(new FakeEventsApi());
      await screen.findByRole("heading", { name: "No events yet" });
      expect(await violations()).toEqual([]);
    });

    it("has no violations while loading", async () => {
      const hub = board();
      hub.listAnswer = "never";
      hub.statsAnswer = "never";
      await events(hub);
      await screen.findByRole("status", { name: "Loading events" });
      expect(await violations()).toEqual([]);
    });

    it("has no violations when the list and chart fail", async () => {
      const hub = board();
      hub.listAnswer = problem(403, "forbidden", "Only the operator.");
      hub.statsAnswer = problem(403, "forbidden", "Only the operator.");
      await events(hub);
      await screen.findByText("Couldn't load events.");
      await screen.findByText("Couldn't load the chart.");
      expect(await violations()).toEqual([]);
    });

    it("has no violations when the selected event is gone", async () => {
      await events(board(), "/events?event=evt_01M95W00000000000000000000");
      await screen.findByRole("heading", { name: "This event is gone" });
      expect(await violations()).toEqual([]);
    });

    it("has no violations on Overview with the Event stream", async () => {
      document.documentElement.dataset["theme"] = theme;
      const apps = Array.from({ length: 4 }, (_, i) =>
        anApp(`app-${String(i)}`),
      );
      await renderDashboard({
        apps,
        traffic: trafficOf(apps.map((a) => someTraffic(a.app))),
        tokens: [],
        api: board().handle,
      });
      const stream = await screen.findByRole("region", {
        name: "Event stream",
      });
      await within(stream).findAllByRole("link", { name: /invoice\.created/ });
      expect(await violations()).toEqual([]);
    });
  });
});
