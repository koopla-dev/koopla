// The sidebar's footer (design/specs/dashboard-settings.md §1.2): who is
// signed in, Sign out, and the docs line.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asRole, renderDashboard, signedOut } from "./render.js";

Element.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sidebar = () => screen.getByRole("complementary");
const signedInAs = (name: string) =>
  within(sidebar()).getByRole("group", { name });
const signOutButton = () =>
  within(sidebar()).getByRole("button", { name: "Sign out of hub.local" });

const reply = (status: number, code?: string) => () =>
  Promise.resolve(
    code === undefined
      ? new Response(null, { status })
      : new Response(JSON.stringify({ title: "x", status, code }), {
          status,
          headers: { "Content-Type": "application/problem+json" },
        }),
  );

/** A fake hub that answers DELETE /api/v1/session with answer. */
function hubWith(answer: () => Promise<Response>) {
  const deletes: string[] = [];
  const api = (url: string, init?: RequestInit): Promise<Response> => {
    if (url === "/api/v1/session" && init?.method === "DELETE") {
      deletes.push(url);
      return answer();
    }
    return new Promise<Response>(() => undefined);
  };
  return { api, deletes };
}

describe("who is signed in", () => {
  it("names a member: avatar, name, role, and a group that says it", async () => {
    await renderDashboard({ status: asRole("viewer") });
    const group = signedInAs("Signed in as Mira K., viewer");
    expect(within(group).getByText("Mira K.")).toBeTruthy();
    expect(within(group).getByText("Viewer")).toBeTruthy();
    const avatar = within(group).getByText("MK");
    expect(avatar.getAttribute("aria-hidden")).toBe("true");
    expect(avatar.className).toContain("size-28");
    expect(avatar.className).toContain("rounded-circle");
    expect(avatar.className).toContain("bg-border-control");
    expect(avatar.className).toContain("text-11");
  });

  it.each([
    ["editor", "Editor"],
    ["owner", "Owner"],
  ] as const)("says the role of an %s", async (role, word) => {
    await renderDashboard({ status: asRole(role, "Alex N.") });
    const group = signedInAs(`Signed in as Alex N., ${role}`);
    expect(within(group).getByText(word)).toBeTruthy();
    expect(within(group).getByText("AN")).toBeTruthy();
  });

  it("shows the operator as Operator, Owner, with OP", async () => {
    await renderDashboard();
    const group = signedInAs("Signed in as Operator, owner");
    expect(within(group).getByText("Operator")).toBeTruthy();
    expect(within(group).getByText("Owner")).toBeTruthy();
    expect(within(group).getByText("OP")).toBeTruthy();
  });

  it("keeps a long name on one line, with the whole name in title", async () => {
    const name = "Bartholomew Montgomery-Featherstonehaugh III of Somewhere";
    await renderDashboard({ status: asRole("editor", name) });
    const shown = within(signedInAs(`Signed in as ${name}, editor`))
      .getByText(name)
      .closest("[title]");
    expect(shown?.getAttribute("title")).toBe(name);
    expect(shown?.className).toContain("truncate");
    expect(within(sidebar()).getByText("BM")).toBeTruthy();
  });

  it("gives a name that starts with a digit or symbol the # avatar", async () => {
    await renderDashboard({ status: asRole("viewer", "42") });
    expect(within(sidebar()).getByText("#")).toBeTruthy();
  });

  it("shows no person until the hub has said who is asking", async () => {
    await renderDashboard({
      status: { phase: "connecting", hub: undefined, settled: false },
    });
    await screen.findByRole("complementary");
    expect(
      within(sidebar()).queryByRole("group", { name: /Signed in/ }),
    ).toBeNull();
    expect(
      within(sidebar()).queryByRole("button", { name: /Sign out/ }),
    ).toBeNull();
    expect(within(sidebar()).getByText("Docs and spec")).toBeTruthy();
  });
});

describe("the docs line", () => {
  it("joins the docs link and the licence on one line, 12px", async () => {
    await renderDashboard({ status: asRole("viewer") });
    const link = within(sidebar()).getByRole("link", {
      name: "Docs and spec",
    });
    expect(link.getAttribute("href")).toBe("https://koopla.dev/docs");
    const line = link.parentElement;
    expect(line?.textContent).toBe("Docs and spec · AGPL-3.0");
    expect(line?.className).toContain("text-12");
    // The line sits under the person's row.
    const group = signedInAs("Signed in as Mira K., viewer");
    expect(
      group.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("is all there is while signed out", async () => {
    await renderDashboard({ status: signedOut });
    expect(
      within(sidebar()).queryByRole("group", { name: /Signed in/ }),
    ).toBeNull();
    expect(
      within(sidebar()).queryByRole("button", { name: /Sign out/ }),
    ).toBeNull();
    expect(within(sidebar()).getByText("Docs and spec")).toBeTruthy();
  });

  it("hides the person once signed out, then again after signing in", async () => {
    const { live } = await renderDashboard({ status: asRole("owner") });
    live.set({ phase: "signedOut", sessionEnded: true });
    expect(
      within(sidebar()).queryByRole("group", { name: /Signed in/ }),
    ).toBeNull();
    // Signed in again: the last person's name stays hidden until the hub
    // says who is asking now.
    live.set({ phase: "connecting", sessionEnded: false });
    expect(
      within(sidebar()).queryByRole("group", { name: /Signed in/ }),
    ).toBeNull();
    live.set({ phase: "online" });
    expect(signedInAs("Signed in as Mira K., owner")).toBeTruthy();
  });
});

describe("Sign out", () => {
  it("is a text button named for the hub, in the person's row, 12px", async () => {
    await renderDashboard({ status: asRole("viewer") });
    const button = signOutButton();
    expect(button.textContent).toBe("Sign out");
    expect(button.className).toContain("text-12");
    expect(button.className).toContain("text-text-muted");
    expect(button.className).toContain("hover:text-text-primary");
    expect(button.className).toContain("min-h-24");
    expect(signedInAs("Signed in as Mira K., viewer").contains(button)).toBe(
      true,
    );
  });

  it("ends the session, then shows sign-in without the ended notice", async () => {
    const user = userEvent.setup();
    const { api, deletes } = hubWith(reply(204));
    const { live, queryClient, router } = await renderDashboard({
      path: "/rules",
      status: asRole("editor"),
      api,
    });
    queryClient.setQueryData(["apps"], [{ app: "mira-private" }]);
    await user.click(signOutButton());

    expect(deletes).toEqual(["/api/v1/session"]);
    expect(live.endSession).toHaveBeenCalledOnce();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sign in" }),
    ).toBeTruthy();
    // Nothing ended unasked: no banner text, and the live region stays quiet.
    expect(screen.queryByText("Signed out of hub.local.")).toBeNull();
    expect(
      screen.getAllByRole("status").every((s) => s.textContent === ""),
    ).toBe(true);
    // Same URL, the person's data gone, and focus on the new heading, as
    // when any session ends: the button that had it is gone.
    expect(router.state.location.href).toBe("/rules");
    expect(queryClient.getQueryData(["apps"])).toBeUndefined();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Sign in" }),
    );
    expect(
      within(sidebar()).queryByRole("group", { name: /Signed in/ }),
    ).toBeNull();
  });

  it("still ends the session when the hub says it was already gone", async () => {
    const user = userEvent.setup();
    const { api } = hubWith(reply(401, "unauthenticated"));
    const { live } = await renderDashboard({
      status: asRole("viewer"),
      api,
    });
    await user.click(signOutButton());
    await waitFor(() => {
      expect(live.endSession).toHaveBeenCalledOnce();
    });
  });

  it("stays signed in and says so when the hub fails", async () => {
    const user = userEvent.setup();
    const { api } = hubWith(reply(500, "internal"));
    const { live } = await renderDashboard({
      status: asRole("viewer"),
      api,
    });
    await user.click(signOutButton());
    const alert = await within(sidebar()).findByRole("alert");
    expect(alert.textContent).toBe("Couldn't sign out. Try again.");
    expect(live.endSession).not.toHaveBeenCalled();
    expect(signOutButton()).toBeTruthy();
  });

  it("says so when the hub can't be reached, and works on the next try", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const { api } = hubWith(() =>
      ++attempt === 1
        ? Promise.reject(new TypeError("Failed to fetch"))
        : Promise.resolve(new Response(null, { status: 204 })),
    );
    const { live } = await renderDashboard({
      status: asRole("viewer"),
      api,
    });
    await user.click(signOutButton());
    await within(sidebar()).findByRole("alert");
    await user.click(signOutButton());
    await waitFor(() => {
      expect(live.endSession).toHaveBeenCalledOnce();
    });
    expect(within(sidebar()).queryByRole("alert")).toBeNull();
  });

  it("sends one request for two quick presses", async () => {
    const user = userEvent.setup();
    const { api, deletes } = hubWith(
      () => new Promise<Response>(() => undefined),
    );
    await renderDashboard({ status: asRole("viewer"), api });
    await user.click(signOutButton());
    await user.click(signOutButton());
    expect(deletes).toHaveLength(1);
  });

  it("is reachable by keyboard after the nav", async () => {
    const user = userEvent.setup();
    await renderDashboard({ status: asRole("viewer") });
    signOutButton().focus();
    expect(document.activeElement).toBe(signOutButton());
    await user.tab();
    expect(document.activeElement).toBe(
      within(sidebar()).getByRole("link", { name: "Docs and spec" }),
    );
  });
});

describe.each(["light", "dark"])("axe, in the %s theme", (theme) => {
  it("finds no violations in the sidebar", async () => {
    document.documentElement.dataset["theme"] = theme;
    await renderDashboard({ status: asRole("editor") });
    const result = await axe.run(sidebar(), {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);
    delete document.documentElement.dataset["theme"];
  });
});
