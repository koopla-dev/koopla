// The command palette (spec §4): opening, keyboard, ARIA, states and focus.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app, renderDashboard } from "./render.js";

// jsdom has no layout, so no scrollIntoView.
const scrollIntoView = vi.fn();
Element.prototype.scrollIntoView = scrollIntoView;

beforeEach(() => {
  scrollIntoView.mockClear();
  localStorage.clear();
  delete document.documentElement.dataset["theme"];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const apps = [
  app("invoicer"),
  app("shop", "http"),
  app("field-notes", "websocket", "offline"),
  app("docs-mcp", "mcp"),
];

async function open(user: UserEvent, options = {}) {
  const view = await renderDashboard({ apps, ...options });
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  return { ...view, dialog, input: within(dialog).getByRole("combobox") };
}

const options = () => screen.getAllByRole("option").filter((o) => o.id !== "");
const firstOption = (): HTMLElement => {
  const [first] = options();
  if (!first) throw new Error("no options");
  return first;
};
const active = () => {
  const id = screen.getByRole("combobox").getAttribute("aria-activedescendant");
  return id === null ? undefined : document.getElementById(id)?.textContent;
};
const groups = () =>
  within(screen.getByRole("listbox"))
    .getAllByRole("group")
    .map(
      (g) =>
        g.getAttribute("aria-labelledby") &&
        document.getElementById(g.getAttribute("aria-labelledby") ?? "")
          ?.textContent,
    );

describe("opening", () => {
  it("toggles with Ctrl+K, even from a text field, and focuses the input", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe(
      screen.getByRole("listbox").id,
    );

    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("opens from Overview's search button and returns focus there on Esc", async () => {
    const user = userEvent.setup();
    await renderDashboard({ apps });
    const button = screen.getByRole("button", {
      name: /Search apps, rules, events/,
    });
    await user.click(button);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(document.activeElement).toBe(button);
    });
  });

  it("makes the rest of the app inert and stops the body scrolling", async () => {
    const user = userEvent.setup();
    const { container } = await open(user);
    expect(container.firstElementChild?.hasAttribute("inert")).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("stays open when Ctrl+K comes during the close fade", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    await user.type(input, "shop");
    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("{Control>}k{/Control}");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    expect(dialog.parentElement?.className).not.toContain(
      "animate-palette-out",
    );
    expect((input as HTMLInputElement).value).toBe("shop");
    expect(document.activeElement).toBe(input);
  });

  it("starts with an empty query each time", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    await user.type(input, "shop");
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await user.keyboard("{Control>}k{/Control}");
    expect((await screen.findByRole<HTMLInputElement>("combobox")).value).toBe(
      "",
    );
  });
});

describe("with no query", () => {
  it("lists Pages, the first 5 apps by name and Theme, the first row active", async () => {
    const user = userEvent.setup();
    await open(user);
    expect(groups()).toEqual(["Pages", "Apps", "Theme"]);
    expect(options().map((o) => o.textContent)).toEqual([
      "Overview",
      "Apps",
      "Rules",
      "Events",
      "Contracts",
      "Audit log",
      "Settings",
      "Pair an app",
      "docs-mcpMCP server",
      "field-notesdesktop app",
      "invoicerweb app",
      "shopweb app",
      "Use light theme",
      "Use dark theme",
      "Use system theme",
    ]);
    expect(active()).toBe("Overview");
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
  });

  it("shows an empty hub as a note", async () => {
    const user = userEvent.setup();
    await open(user, { apps: [] });
    expect(screen.getByText(/No apps yet\. Connect one with/)).toBeTruthy();
  });

  it("says apps are loading", async () => {
    const user = userEvent.setup();
    await open(user, { apps: "loading" });
    expect(screen.getByText("Loading apps and rules…")).toBeTruthy();
  });

  it("offers a Retry when apps fail to load, and Tab moves between it and the input", async () => {
    const user = userEvent.setup();
    const { input, fetch } = await open(user, { apps: new Error("down") });
    await screen.findByText(
      /Couldn't load apps and rules\. Pages still work\./,
      {},
      { timeout: 3000 },
    );
    const retry = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Retry",
    });
    await user.tab();
    expect(document.activeElement).toBe(retry);
    await user.tab();
    expect(document.activeElement).toBe(input);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(retry);
    const before = fetch.mock.calls.length;
    await user.click(retry);
    expect(fetch.mock.calls.length).toBeGreaterThan(before);
  });
});

describe("the keyboard", () => {
  it("moves with the arrows across groups and wraps both ways", async () => {
    const user = userEvent.setup();
    await open(user);
    await user.keyboard("{ArrowUp}");
    expect(active()).toBe("Use system theme");
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe("Overview");
    for (let i = 0; i < 8; i++) await user.keyboard("{ArrowDown}");
    expect(active()).toBe("docs-mcpMCP server");
    // The active row scrolls into view.
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
  });

  it("keeps Tab on the input", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    await user.tab();
    expect(document.activeElement).toBe(input);
  });

  it("clears the query on the first Esc and closes on the second", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    await user.type(input, "zzz");
    await user.keyboard("{Escape}");
    expect((input as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("opens the active row with Enter, then focuses the new page's h1", async () => {
    const user = userEvent.setup();
    const { input, router } = await open(user);
    await user.type(input, "rul");
    expect(active()).toBe("Rules");
    await user.keyboard("{Enter}");
    const h1 = await screen.findByRole("heading", { level: 1, name: "Rules" });
    expect(router.state.location.pathname).toBe("/rules");
    await waitFor(() => {
      expect(document.activeElement).toBe(h1);
    });
  });

  it("does nothing on Enter while an IME is composing", async () => {
    const user = userEvent.setup();
    const { input, router } = await open(user);
    await user.type(input, "rul");
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: true,
          bubbles: true,
        }),
      );
    });
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("typing", () => {
  it("matches names, then kinds, and emphasises the match", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    await user.type(input, "web");
    expect(options().map((o) => o.textContent)).toEqual([
      "invoicerweb app",
      "shopweb app",
    ]);
    expect(
      within(firstOption()).getByText("web", {
        selector: "mark",
      }),
    ).toBeTruthy();
  });

  it("opens an app on the Apps page", async () => {
    const user = userEvent.setup();
    const { input, router } = await open(user);
    await user.type(input, "invo");
    await user.keyboard("{Enter}");
    await screen.findByRole("heading", { level: 1, name: "Apps" });
    expect(router.state.location.pathname).toBe("/apps/invoicer");
  });

  it("opens the pairing panel on Apps", async () => {
    const user = userEvent.setup();
    const { input, router } = await open(user);
    await user.type(input, "pair");
    await user.keyboard("{Enter}");
    await screen.findByRole("heading", { level: 1, name: "Apps" });
    expect(router.state.location.search).toEqual({ pair: true });
  });

  it("caps a group at 8 and links to the rest", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 23 }, (_, i) =>
      app(`app-${String(i).padStart(2, "0")}`),
    );
    const { input, router } = await open(user, { apps: many });
    await user.type(input, "app-");
    const rows = options().map((o) => o.textContent);
    expect(rows.filter((r) => r.startsWith("app-"))).toHaveLength(8);
    expect(rows).toContain("See all 23 matching apps");
    await user.click(
      screen.getByRole("option", { name: "See all 23 matching apps" }),
    );
    await screen.findByRole("heading", { level: 1, name: "Apps" });
    expect(router.state.location.search).toEqual({ q: "app-" });
  });

  it("says when nothing matches, and announces the count", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    await user.type(input, "zzz");
    expect(screen.getByText("Nothing matches “zzz”.")).toBeTruthy();
    expect(
      screen.getByText("Try an app name, a rule id or a page."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        within(screen.getByRole("dialog")).getByRole("status").textContent,
      ).toBe("No results");
    });
    await user.clear(input);
    await user.type(input, "web");
    await waitFor(() => {
      expect(
        within(screen.getByRole("dialog")).getByRole("status").textContent,
      ).toBe("2 results");
    });
  });

  it("keeps long names on one line, with the full text in title", async () => {
    const user = userEvent.setup();
    const long =
      "a-very-long-app-name-that-goes-on-and-on-and-on-for-ever-and-ever";
    const { input } = await open(user, { apps: [app(long)] });
    await user.type(input, "very");
    const row = screen.getByRole("option", { name: new RegExp(long) });
    expect(row.getAttribute("title")).toBe(`${long} · web app`);
    expect(row.querySelector(".truncate")).not.toBeNull();
  });
});

describe("the theme rows", () => {
  it("mark the current theme, and apply and save a choice", async () => {
    const user = userEvent.setup();
    const { input } = await open(user);
    const system = screen.getByRole("option", { name: "Use system theme" });
    expect(system.getAttribute("aria-checked")).toBe("true");
    await user.type(input, "light");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.documentElement.dataset["theme"]).toBe("light");
    expect(localStorage.getItem("koopla.theme")).toBe("light");
  });
});
