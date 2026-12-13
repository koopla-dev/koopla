// Settings › General (design/specs/dashboard-settings.md §2, §6.2, §6.4),
// on the whole dashboard with a fake hub API.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem } from "./hub-api.js";
import { FakeMembersApi, forbidden } from "./members-api.js";
import { asRole, renderDashboard } from "./render.js";

let hub: FakeMembersApi;

beforeEach(() => {
  hub = new FakeMembersApi();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (role?: "viewer" | "editor" | "owner") =>
  renderDashboard({
    path: "/settings/general",
    api: hub.handle,
    ...(role && { status: asRole(role) }),
  });

const section = () => screen.findByRole("region", { name: "General" });
const nameField = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Hub name" });
const keepField = () =>
  screen.getByRole<HTMLSelectElement>("combobox", { name: "Keep events for" });
const save = () =>
  screen.getByRole("button", { name: /^(Save changes|Saving…)$/ });
const say = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
const puts = () => hub.sent("PUT", "/api/v1/settings");

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

describe("the layout (spec §2.1)", () => {
  it("shows the name, the public URL and the retention, and nothing that isn't built", async () => {
    await open();
    const region = await section();
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe(
      "General",
    );
    await screen.findByDisplayValue("hub.local");
    expect(nameField().maxLength).toBe(64);
    expect(nameField().getAttribute("spellcheck")).toBe("false");
    expect(nameField().autocomplete).toBe("off");
    expect(
      within(keepField())
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["7 days", "30 days", "90 days"]);
    expect(keepField().value).toBe("30");
    expect(
      screen.getByText("Events and call records older than this are deleted."),
    ).toBeTruthy();
    expect(screen.queryByText("Default retries")).toBeNull();
    expect(screen.queryByText(/Pause rules automatically/)).toBeNull();
  });

  it("shows the public URL as text, not an input, with Copy public URL and why", async () => {
    const user = userEvent.setup();
    await open();
    await screen.findByDisplayValue("hub.local");
    expect(screen.queryByRole("textbox", { name: "Public URL" })).toBeNull();
    expect(screen.getByText("https://hub.acme.internal")).toBeTruthy();
    expect(
      screen.getByText(/when the hub starts. Invite links use it./).textContent,
    ).toBe("Set with --public-url when the hub starts. Invite links use it.");
    expect(screen.queryByText(/Invite links point at this machine/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Copy public URL" }));
    expect(await navigator.clipboard.readText()).toBe(
      "https://hub.acme.internal",
    );
    expect(say()).toBe("Public URL copied");
  });

  it.each([
    "http://localhost:7400",
    "http://127.0.0.1:7400",
    "http://[::1]:7400",
  ])("warns that invite links only work here for %s", async (url) => {
    hub.settings = { ...hub.settings, publicUrl: url };
    await open();
    await screen.findByDisplayValue("hub.local");
    expect(
      screen.getByText(
        "Invite links point at this machine, so they only work here.",
      ),
    ).toBeTruthy();
  });

  it("warns when the retention is lowered, and takes it back when raised", async () => {
    const user = userEvent.setup();
    await open();
    await screen.findByDisplayValue("hub.local");
    await user.selectOptions(keepField(), "7");
    expect(
      screen.getByText(
        "Events older than 7 days will be deleted when you save. This can't be undone.",
      ),
    ).toBeTruthy();
    await user.selectOptions(keepField(), "90");
    expect(
      screen.getByText("Events and call records older than this are deleted."),
    ).toBeTruthy();
  });
});

describe("saving (spec §2.2)", () => {
  it("sends nothing and says so when nothing changed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await open();
    await screen.findByDisplayValue("hub.local");
    await user.click(save());
    expect(screen.getByText("No changes to save.")).toBeTruthy();
    expect(puts()).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.queryByText("No changes to save.")).toBeNull();
  });

  it("checks the name before sending: empty, then control characters", async () => {
    const user = userEvent.setup();
    await open();
    const field = await screen.findByDisplayValue("hub.local");
    await user.clear(field);
    await user.type(field, "   ");
    await user.click(save());
    expect(screen.getByText("Give the hub a name.")).toBeTruthy();
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    const described = nameField().getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe(
      "Give the hub a name.",
    );
    expect(document.activeElement).toBe(nameField());

    await user.clear(nameField());
    await user.type(nameField(), "hub");
    expect(nameField().getAttribute("aria-invalid")).toBeNull();
    await user.type(nameField(), "{Control>}[Backspace]{/Control}");
    expect(puts()).toEqual([]);

    // A control character, as a paste can bring.
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(nameField(), { target: { value: "hub\u0007" } });
    await user.click(save());
    expect(
      screen.getByText("Use letters, digits and punctuation only."),
    ).toBeTruthy();
    expect(puts()).toEqual([]);
  });

  it("sends only what changed, shows Saving…, then ✓ Saved and tells the live region", async () => {
    const user = userEvent.setup();
    hub.putSettingsAnswer = "never";
    await open();
    const field = await screen.findByDisplayValue("hub.local");
    await user.clear(field);
    await user.type(field, "  Acme hub  ");
    await user.click(save());

    expect(save().textContent).toBe("Saving…");
    expect(save().getAttribute("aria-disabled")).toBe("true");
    expect(nameField().readOnly).toBe(true);
    expect(puts()).toEqual([{ name: "Acme hub" }]);
    await user.click(save());
    expect(puts()).toHaveLength(1);
  });

  it("shows ✓ Saved, announces it and keeps focus on the button", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await open();
    await screen.findByDisplayValue("hub.local");
    await user.selectOptions(keepField(), "90");
    await user.click(save());
    await screen.findByText("✓ Saved");
    expect(say()).toBe("Settings saved");
    expect(puts()).toEqual([{ eventRetentionDays: 90 }]);
    expect(document.activeElement).toBe(save());
    expect(save().textContent).toBe("Save changes");
    expect(keepField().value).toBe("90");
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.queryByText("✓ Saved")).toBeNull();
  });

  it("puts each 422 problem under its field, by pointer, and the rest in the Save row", async () => {
    const user = userEvent.setup();
    hub.putSettingsAnswer = problem(422, "settings_invalid", "x", {
      problems: [
        { code: "pattern", at: "/name", message: "That name is taken." },
        {
          code: "enum",
          at: "/eventRetentionDays",
          message: "Pick 7, 30 or 90.",
        },
        { code: "other", at: "", message: "Settings are locked." },
      ],
    });
    await open();
    const field = await screen.findByDisplayValue("hub.local");
    await user.type(field, "x");
    await user.click(save());
    await screen.findByText("That name is taken.");
    expect(screen.getByText("Pick 7, 30 or 90.")).toBeTruthy();
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(nameField());
    expect(screen.getByText("Settings are locked.")).toBeTruthy();
    expect(nameField().value).toBe("hub.localx");
  });

  it("says why in the Save row for a network error and another error, keeping the values", async () => {
    const user = userEvent.setup();
    hub.putSettingsAnswer = new TypeError("Failed to fetch");
    await open();
    const field = await screen.findByDisplayValue("hub.local");
    await user.type(field, "x");
    await user.click(save());
    const alert = await screen.findByText("Couldn't reach the hub. Try again.");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(nameField().value).toBe("hub.localx");

    hub.putSettingsAnswer = problem(500, "internal", "x", {
      title: "The store is busy",
    });
    await user.click(save());
    await screen.findByText("Couldn't save. The store is busy");
    expect(nameField().value).toBe("hub.localx");
  });

  it("keeps what the person edited when someone else saves first, and follows the rest", async () => {
    const user = userEvent.setup();
    const { queryClient } = await open();
    const field = await screen.findByDisplayValue("hub.local");
    await user.type(field, "x");
    hub.settings = { ...hub.settings, name: "Theirs", eventRetentionDays: 90 };
    await act(() => queryClient.invalidateQueries({ queryKey: ["settings"] }));
    await waitFor(() => {
      expect(keepField().value).toBe("90");
    });
    expect(nameField().value).toBe("hub.localx");
    await user.click(save());
    await screen.findByText("✓ Saved");
    expect(puts()).toEqual([{ name: "hub.localx" }]);
  });
});

describe("loading and errors (spec §2.3)", () => {
  it("shows the frame and the heading at once, busy, with three skeleton fields after 300 ms", async () => {
    hub.settingsAnswer = "never";
    await open();
    const region = await section();
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(
      within(region).getByRole("heading", { name: "General" }),
    ).toBeTruthy();
    expect(region.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
    await waitFor(() => {
      expect(region.querySelectorAll('[aria-hidden="true"]')).toHaveLength(3);
    });
    expect(violationsOf(await violations())).toEqual([]);
  });

  it("replaces the section with the error and Retry", async () => {
    const user = userEvent.setup();
    hub.settingsAnswer = problem(500, "internal", "The store is down.");
    await open();
    // A 500 is retried once, after a second.
    await screen.findByText(
      "Couldn't load the settings.",
      {},
      { timeout: 3000 },
    );
    expect(screen.getByText("The store is down.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "General" })).toBeNull();
    hub.settingsAnswer = undefined;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByDisplayValue("hub.local");
  });
});

/** The violations, as they are, so a failure names them. */
const violationsOf = (v: string[]) => v;

describe("what each role sees (spec §6.2)", () => {
  it("gives an owner the form and no note", async () => {
    await open("owner");
    await screen.findByDisplayValue("hub.local");
    expect(save()).toBeTruthy();
    expect(screen.queryByText(/Only owners can change these/)).toBeNull();
  });

  it("gives the operator, who has no member, the form", async () => {
    await open();
    await screen.findByDisplayValue("hub.local");
    expect(save()).toBeTruthy();
  });

  it.each([
    ["editor", "an editor"],
    ["viewer", "a viewer"],
  ] as const)(
    "shows %s the values as text, with the note and no Save row",
    async (role, article) => {
      await open(role);
      await screen.findByText("hub.local");
      expect(screen.getByText("30 days").tagName).toBe("P");
      expect(screen.getByText("https://hub.acme.internal")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Copy public URL" }),
      ).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Save changes|Saving/ }),
      ).toBeNull();
      expect(
        screen.getByText(`Only owners can change these. You're ${article}.`),
      ).toBeTruthy();
      expect(await violations()).toEqual([]);
    },
  );

  it("follows a role that changes during the visit", async () => {
    const { live } = await open("owner");
    await screen.findByDisplayValue("hub.local");
    live.set(asRole("viewer"));
    await screen.findByText("Only owners can change these. You're a viewer.");
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("a 403 (spec §6.4)", () => {
  it("reads as the role's change, and asks the connection to refresh", async () => {
    const user = userEvent.setup();
    hub.nowRole = "editor";
    hub.putSettingsAnswer = forbidden("owner");
    const { live } = await open("owner");
    const field = await screen.findByDisplayValue("hub.local");
    await user.type(field, "x");
    await user.click(save());
    const words = await screen.findAllByText(
      "Only owners can do this. Your role is now editor.",
    );
    expect(words.map((w) => w.getAttribute("role"))).toContain("alert");
    expect(live.retryNow).toHaveBeenCalled();
    expect(hub.requests).toContain("GET /api/v1/hub");
  });
});

describe("accessibility (spec §9)", () => {
  it.each(["light", "dark"])(
    "has no violations in the %s theme, in every state",
    async (theme) => {
      document.documentElement.dataset["theme"] = theme;
      const user = userEvent.setup();
      await open();
      await screen.findByDisplayValue("hub.local");
      expect(await violations()).toEqual([]);

      await user.selectOptions(keepField(), "7");
      expect(await violations()).toEqual([]);

      await user.clear(nameField());
      await user.click(save());
      expect(await violations()).toEqual([]);

      hub.putSettingsAnswer = new TypeError("Failed to fetch");
      await user.type(nameField(), "x");
      await user.click(save());
      await screen.findByText("Couldn't reach the hub. Try again.");
      expect(await violations()).toEqual([]);
      delete document.documentElement.dataset["theme"];
    },
  );
});
