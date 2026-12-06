// axe-core on the shell in both themes (ADR-0008 §10). jsdom computes no
// styles, so colour contrast is checked by design/test/themes.test.ts here,
// and in a real browser by the e2e script.
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeHubApi, problem, token } from "./hub-api.js";
import { app, renderDashboard, signedOut } from "./render.js";

Element.prototype.scrollIntoView = vi.fn();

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
  });
});
