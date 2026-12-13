// Settings › Members (design/specs/dashboard-settings.md §3, §6.2, §6.4),
// on the whole dashboard with a fake hub API.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem } from "./hub-api.js";
import {
  ALEX,
  FakeMembersApi,
  forbidden,
  INVITE_LINK,
  invite,
  member,
  MIRA,
} from "./members-api.js";
import { asRole, renderDashboard } from "./render.js";

let hub: FakeMembersApi;

// The signed-in person's own row: asRole's member id.
const ME = { ...ALEX, id: "mem_0123456789abcdef" };

beforeEach(() => {
  hub = new FakeMembersApi();
  hub.members = [ME, MIRA];
  hub.invites = [invite("jonas@acme.io", {}, 3)];
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const setup = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

const open = (role?: "viewer" | "editor" | "owner") =>
  renderDashboard({
    path: "/settings/members",
    api: hub.handle,
    ...(role && { status: asRole(role, "Alex N.") }),
  });

const ready = async (role?: "viewer" | "editor" | "owner") => {
  const view = await open(role);
  await screen.findByText("Mira K.");
  return view;
};

const emailField = () =>
  screen.getByRole<HTMLInputElement>("textbox", {
    name: "Email address to invite",
  });
const roleSelect = () =>
  screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Role for the invite",
  });
const inviteButton = () =>
  screen.getByRole("button", { name: /^(Invite as \w+|Inviting…)$/ });
const manage = (name: string) =>
  screen.getByRole("button", { name: `Manage ${name}` });
const manageRow = (name: string) =>
  screen.getByRole("group", { name: `Manage ${name}` });
const result = () =>
  screen.getByRole("region", { name: /^(Invite for|New sign-in link for)/ });
const say = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
const alerts = () =>
  screen
    .getAllByRole("alert")
    .map((a) => a.textContent)
    .filter((t) => t !== "")
    .join("|");

async function violations(): Promise<string[]> {
  const run = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return run.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

async function invites(
  user: ReturnType<typeof userEvent.setup>,
  address = "new@acme.io",
) {
  await user.type(emailField(), address);
  await user.click(inviteButton());
  return result;
}

describe("the list (spec §3.1, §3.4)", () => {
  it("shows each person with their initials, email and role, and their own row as you", async () => {
    await ready("owner");
    const region = screen.getByRole("region", { name: "Members" });
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe(
      "Members",
    );
    const items = within(region)
      .getAllByRole("listitem")
      .map((i) => i.textContent);
    expect(items[0]).toBe("ANAlex N. · youalex@acme.ioOwnerManage");
    expect(items[1]).toBe("MKMira K.mira@acme.ioEditorManage");
    expect(items[2]).toBe(
      "Jjonas@acme.ioInvited Dec 13 · expires Dec 20Viewer · invitedManage",
    );
    expect(screen.getByText("· you", { exact: false })).toBeTruthy();
    expect(screen.getByText("Viewer · invited")).toBeTruthy();
    expect(screen.getByText("Invited Dec 13 · expires Dec 20")).toBeTruthy();
    expect(screen.getByText("jonas@acme.io")).toBeTruthy();
  });

  it("names the people in the order the API sends, then the invites", async () => {
    await ready("owner");
    const names = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(names[0]).toContain("Alex N.");
    expect(names[1]).toContain("Mira K.");
    expect(names[2]).toContain("jonas@acme.io");
  });

  it("puts the year on a date outside the current one", async () => {
    hub.invites = [
      invite("jonas@acme.io", {
        createdAt: "2026-12-30T12:00:00.000Z",
        expiresAt: "2027-01-06T12:00:00.000Z",
      }),
    ];
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    await ready("owner");
    expect(
      screen.getByText("Invited Dec 30 · expires Jan 6, 2027"),
    ).toBeTruthy();
  });

  it("shows an invite that has run out as expired, with Invite again in its row", async () => {
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    const user = setup();
    await ready("owner");
    expect(screen.getByText("Viewer · expired")).toBeTruthy();
    expect(screen.getByText("Invite expired Dec 20")).toBeTruthy();
    await user.click(
      screen.getByRole("button", {
        name: "Manage the invite for jonas@acme.io",
      }),
    );
    expect(screen.getByRole("button", { name: "Invite again" })).toBeTruthy();
  });

  it("shows a reset in progress on the member's own row, not as an invite", async () => {
    hub.invites = [
      invite("mira@acme.io", { member: MIRA.id, role: "editor" }, 4),
    ];
    await ready("owner");
    expect(
      screen.getByText("· new sign-in link sent, expires Dec 20", {
        exact: false,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Editor · invited")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("wraps a long name and an odd address, and keeps IDN as stored", async () => {
    hub.members = [ME, member("N".repeat(80), "jürgen@bücher.de", "viewer", 9)];
    hub.invites = [];
    await open("owner");
    await screen.findByText("jürgen@bücher.de");
    expect(screen.getByText("N".repeat(80)).tagName).toBe("BDI");
  });
});

describe("the empty states (spec §3.6)", () => {
  it("tells the operator to invite the first owner when no one has joined", async () => {
    hub.members = [];
    hub.invites = [];
    await open();
    await screen.findByText(
      "No one has joined yet. Invite the first owner, usually yourself: you'll sign in with your own token from then on, and keep the operator token for emergencies.",
    );
  });

  it("says only 'No one has joined yet.' above invites that are all there is", async () => {
    hub.members = [];
    await open();
    await screen.findByText("No one has joined yet.");
    expect(screen.getByText("jonas@acme.io")).toBeTruthy();
  });
});

describe("loading and errors (spec §3.6)", () => {
  it("shows the header and its invite row at once, then three rows after 300 ms", async () => {
    hub.membersAnswer = "never";
    await open();
    const region = await screen.findByRole("region", { name: "Members" });
    expect(
      within(region).getByRole("heading", { name: "Members" }),
    ).toBeTruthy();
    expect(emailField()).toBeTruthy();
    const busy = screen.getByRole("region", { name: "Loading the members" });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.children).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(busy.children).toHaveLength(3);
    expect(await violations()).toEqual([]);
  });

  it("shows the error and Retry in place of the rows, under the header", async () => {
    const user = setup();
    hub.membersAnswer = problem(403, "forbidden", "No.", { role: "viewer" });
    await open();
    await screen.findByText("Couldn't load the members.");
    expect(screen.getByText("No.")).toBeTruthy();
    expect(emailField()).toBeTruthy();
    expect(await violations()).toEqual([]);
    hub.membersAnswer = undefined;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Mira K.");
  });
});

describe("inviting (spec §3.2)", () => {
  it("has the field, the role select and a button that follows it", async () => {
    const user = setup();
    await ready("owner");
    const field = emailField();
    expect(field.type).toBe("email");
    expect(field.placeholder).toBe("name@company.com");
    expect(field.maxLength).toBe(254);
    expect(field.autocomplete).toBe("off");
    expect(
      within(roleSelect())
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Viewer", "Editor", "Owner"]);
    expect(roleSelect().value).toBe("viewer");
    expect(inviteButton().textContent).toBe("Invite as viewer");
    await user.selectOptions(roleSelect(), "editor");
    expect(inviteButton().textContent).toBe("Invite as editor");
    await user.selectOptions(roleSelect(), "owner");
    expect(inviteButton().textContent).toBe("Invite as owner");
  });

  it("asks for an address before sending, and for one with a single @", async () => {
    const user = setup();
    await ready("owner");
    await user.click(inviteButton());
    expect(alerts()).toBe("Enter an email address.");
    expect(emailField().getAttribute("aria-invalid")).toBe("true");
    const described = emailField().getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe(
      "Enter an email address.",
    );
    expect(document.activeElement).toBe(emailField());

    await user.type(emailField(), "nobody");
    await user.click(inviteButton());
    expect(alerts()).toBe("Enter an email address like name@company.com.");
    await user.clear(emailField());
    await user.type(emailField(), "a@b@c.io");
    await user.click(inviteButton());
    expect(alerts()).toBe("Enter an email address like name@company.com.");
    expect(hub.sent("POST", "/api/v1/invites")).toEqual([]);
  });

  it("sends the trimmed, lower-cased address and the role on Enter", async () => {
    const user = setup();
    await ready("owner");
    await user.selectOptions(roleSelect(), "editor");
    await user.type(emailField(), "  New@Acme.IO {Enter}");
    await screen.findByRole("region", { name: /Invite for/ });
    expect(hub.sent("POST", "/api/v1/invites")).toEqual([
      { email: "new@acme.io", role: "editor" },
    ]);
  });

  it("accepts an IDN address: the hub decides", async () => {
    const user = setup();
    await ready("owner");
    await invites(user, "jürgen@bücher.de");
    expect(hub.sent("POST", "/api/v1/invites")).toEqual([
      { email: "jürgen@bücher.de", role: "viewer" },
    ]);
  });

  it("shows Inviting… with the field read-only while the request is out", async () => {
    const user = setup();
    hub.inviteAnswer = "never";
    await ready("owner");
    await invites(user);
    expect(inviteButton().textContent).toBe("Inviting…");
    expect(inviteButton().getAttribute("aria-disabled")).toBe("true");
    expect(emailField().readOnly).toBe(true);
    await user.click(inviteButton());
    expect(hub.sent("POST", "/api/v1/invites")).toHaveLength(1);
  });
});

describe("the invite result (spec §3.3)", () => {
  it("shows the link once, whether it was emailed, and until when", async () => {
    const user = setup();
    await ready("owner");
    await invites(user, "jonas@acme.io");
    const panel = result();
    const heading = within(panel).getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe("✓ Invite for jonas@acme.io created");
    expect(document.activeElement).toBe(heading);
    expect(
      within(panel).getByText(
        "We emailed the link to jonas@acme.io. You can also copy it and send it yourself.",
      ),
    ).toBeTruthy();
    expect(within(panel).getByText(INVITE_LINK)).toBeTruthy();
    expect(
      within(panel).getByText(
        "It works once, until Dec 20. Anyone who has it can join as a viewer.",
      ),
    ).toBeTruthy();
    // It sits between the header and the rows.
    expect(
      panel.compareDocumentPosition(screen.getByRole("list")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The pending invite's row comes from the members topic.
    expect(emailField().value).toBe("");
  });

  it("names the role the invite was for", async () => {
    const user = setup();
    await ready("owner");
    await user.selectOptions(roleSelect(), "owner");
    await invites(user);
    expect(
      within(result()).getByText(
        "It works once, until Dec 20. Anyone who has it can join as an owner.",
      ),
    ).toBeTruthy();
  });

  it.each([
    [
      { emailed: false, emailError: "not_configured" as const },
      "Email isn't set up on this hub, so nothing was sent. Copy the link and send it to new@acme.io yourself.",
      false,
    ],
    [
      { emailed: false, emailError: "refused" as const },
      "The mail server refused the message. Copy the link and send it to new@acme.io yourself.",
      true,
    ],
    [
      { emailed: false, emailError: "unreachable" as const },
      "Couldn't reach the mail server. Copy the link and send it to new@acme.io yourself.",
      true,
    ],
  ])("words %j", async (created, words, warns) => {
    const user = setup();
    hub.created = created;
    await ready("owner");
    await invites(user);
    const line = within(result()).getByText(words);
    expect(line.className.includes("text-status-warning")).toBe(warns);
  });

  it("copies the link, shows ✓ and tells the live region", async () => {
    const user = setup();
    await ready("owner");
    await invites(user);
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await navigator.clipboard.readText()).toBe(INVITE_LINK);
    expect(say()).toBe("Invite link copied");
  });

  it("selects the link and says how to copy it when the clipboard refuses", async () => {
    const user = setup();
    await ready("owner");
    await invites(user);
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("no clipboard"),
    );
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(alerts()).toMatch(
      /^Copy didn't work\. The link is selected: press /,
    );
  });

  it("closes only with Done, which focuses the email field; Esc does nothing", async () => {
    const user = setup();
    await ready("owner");
    await invites(user);
    await user.keyboard("{Escape}");
    expect(result()).toBeTruthy();
    await user.click(within(result()).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: /Invite for/ })).toBeNull();
    expect(document.activeElement).toBe(emailField());
  });

  it("is replaced by a second invite", async () => {
    const user = setup();
    await ready("owner");
    await invites(user, "one@acme.io");
    await user.type(emailField(), "two@acme.io");
    await user.click(inviteButton());
    await screen.findByRole("heading", { name: /two@acme.io created/ });
    expect(screen.getAllByRole("region", { name: /Invite for/ })).toHaveLength(
      1,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: /two@acme.io created/ }),
    );
  });

  it("puts the pending invite in the list at once", async () => {
    const user = setup();
    await ready("owner");
    await invites(user, "new@acme.io");
    await waitFor(() => {
      expect(screen.getAllByText("Viewer · invited")).toHaveLength(2);
    });
    expect(
      screen.getAllByText("new@acme.io", { selector: "bdi" }),
    ).toHaveLength(2);
  });

  it("keeps the link out of the caches, storage and every URL", async () => {
    const user = setup();
    const { queryClient, fetch, router } = await ready("owner");
    await invites(user);
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    const secret = INVITE_LINK.slice(INVITE_LINK.indexOf("#") + 1);
    const held = JSON.stringify([
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => [m.state.data, m.state.variables]),
    ]);
    expect(held).not.toContain(secret);
    expect(window.localStorage).toHaveLength(0);
    expect(window.sessionStorage).toHaveLength(0);
    expect(window.location.href).not.toContain(secret);
    expect(router.state.location.href).not.toContain(secret);
    expect(fetch.mock.calls.map((c) => c[0] as string).join(" ")).not.toContain(
      secret,
    );
  });

  it("reads Done as the way out once the person moves on: the link leaves with the page", async () => {
    const user = setup();
    const { router } = await ready("owner");
    await invites(user);
    await act(() => router.navigate({ to: "/settings/general" }));
    await act(() => router.navigate({ to: "/settings/members" }));
    await screen.findByText("Mira K.");
    expect(screen.queryByRole("region", { name: /Invite for/ })).toBeNull();
    expect(screen.queryByText(INVITE_LINK)).toBeNull();
  });
});

describe("the invite's errors (spec §3.3)", () => {
  const fails = async (answer: Response | Error, words: string) => {
    const user = setup();
    hub.inviteAnswer = answer;
    await ready("owner");
    await user.type(emailField(), "mira@acme.io");
    await user.click(inviteButton());
    await screen.findByText(words);
    expect(emailField().value).toBe("mira@acme.io");
    expect(emailField().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(emailField());
    expect(screen.getByText(words).getAttribute("role")).toBe("alert");
  };

  it("409 member_exists", () =>
    fails(
      problem(409, "member_exists", "Already."),
      "mira@acme.io is already a member.",
    ));

  it("422 members_invalid with a message for the email", () =>
    fails(
      problem(422, "members_invalid", "x", {
        problems: [
          { code: "x", at: "/email", message: "That domain can't be used." },
        ],
      }),
      "That domain can't be used.",
    ));

  it("422 members_invalid without one", () =>
    fails(
      problem(422, "members_invalid", "x", {
        problems: [{ code: "x", at: "/role", message: "Odd role." }],
      }),
      "The hub didn't accept this address.",
    ));

  it("409 single_user_hub", () =>
    fails(
      problem(409, "single_user_hub", "x"),
      "This hub runs for one person, so it can't invite anyone.",
    ));

  it("a network error", () =>
    fails(
      new TypeError("Failed to fetch"),
      "Couldn't reach the hub. Try again.",
    ));

  it("anything else", () =>
    fails(
      problem(500, "internal", "The store is busy."),
      "Couldn't invite: The store is busy.",
    ));

  it("a 403 reads as the role's change (§6.4) and asks the connection to refresh", async () => {
    const user = setup();
    hub.nowRole = "editor";
    hub.inviteAnswer = forbidden("owner");
    const { live } = await ready("owner");
    await invites(user);
    await screen.findAllByText(
      "Only owners can do this. Your role is now editor.",
    );
    expect(live.retryNow).toHaveBeenCalled();
    expect(say()).toBe("Only owners can do this. Your role is now editor.");
  });
});

describe("the manage row (spec §3.4, §3.5)", () => {
  it("opens under its row, one at a time, and Esc closes it and focuses Manage", async () => {
    const user = setup();
    await ready("owner");
    const button = manage("Mira K.");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBe(manageRow("Mira K.").id);
    expect(manageRow("Mira K.").closest("li")).toBe(button.closest("li"));
    await user.click(manage("Alex N."));
    expect(screen.queryByRole("group", { name: "Manage Mira K." })).toBeNull();
    expect(manageRow("Alex N.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Manage Alex N." })).toBeNull();
    expect(document.activeElement).toBe(manage("Alex N."));
  });

  it("has Role, Change role, Reset sign-in and Remove, with what each does", async () => {
    const user = setup();
    await ready("owner");
    await user.click(manage("Mira K."));
    const row = within(manageRow("Mira K."));
    expect(
      row.getByRole<HTMLSelectElement>("combobox", { name: "Role" }).value,
    ).toBe("editor");
    expect(row.getByRole("button", { name: "Change role" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Reset sign-in" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(
      row.getByText(
        "Ends their sessions and makes a new sign-in link. Use it when they've lost their token.",
      ),
    ).toBeTruthy();
    expect(
      row.getByText(
        "They lose access at once. The audit log keeps their entries.",
      ),
    ).toBeTruthy();
  });

  describe("changing the role", () => {
    it("says so and sends nothing when the role is the current one", async () => {
      const user = setup();
      await ready("owner");
      await user.click(manage("Mira K."));
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", {
          name: "Change role",
        }),
      );
      expect(screen.getByText("Mira K. is already an editor.")).toBeTruthy();
      expect(hub.requests.filter((r) => r.startsWith("PUT"))).toEqual([]);
    });

    it("sends the role, announces it, refetches, closes and focuses Manage", async () => {
      const user = setup();
      await ready("owner");
      await user.click(manage("Mira K."));
      const row = within(manageRow("Mira K."));
      await user.selectOptions(
        row.getByRole("combobox", { name: "Role" }),
        "owner",
      );
      await user.click(row.getByRole("button", { name: "Change role" }));
      await waitFor(() => {
        expect(
          screen.queryByRole("group", { name: "Manage Mira K." }),
        ).toBeNull();
      });
      expect(hub.sent("PUT", `/api/v1/members/${MIRA.id}/role`)).toEqual([
        { role: "owner" },
      ]);
      expect(say()).toBe("Mira K. is now an owner");
      expect(document.activeElement).toBe(manage("Mira K."));
      await waitFor(() => {
        expect(
          within(screen.getByRole("region", { name: "Members" })).getAllByText(
            "Owner",
            { selector: "span" },
          ),
        ).toHaveLength(2);
      });
    });

    it("shows Changing… and keeps the row's other controls aria-disabled", async () => {
      const user = setup();
      hub.roleAnswer = "never";
      await ready("owner");
      await user.click(manage("Mira K."));
      const row = within(manageRow("Mira K."));
      await user.selectOptions(
        row.getByRole("combobox", { name: "Role" }),
        "viewer",
      );
      await user.click(row.getByRole("button", { name: "Change role" }));
      const busy = row.getByRole("button", { name: "Changing…" });
      expect(busy.getAttribute("aria-disabled")).toBe("true");
      expect(
        row
          .getByRole("button", { name: "Reset sign-in" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(
        row
          .getByRole("button", { name: "Remove" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      await user.click(busy);
      expect(hub.sent("PUT", `/api/v1/members/${MIRA.id}/role`)).toHaveLength(
        1,
      );
    });

    it("asks first when you make yourself something lower, and goes back on Cancel", async () => {
      const user = setup();
      await ready("owner");
      await user.click(manage("Alex N."));
      const row = within(manageRow("Alex N."));
      await user.selectOptions(
        row.getByRole("combobox", { name: "Role" }),
        "editor",
      );
      await user.click(row.getByRole("button", { name: "Change role" }));
      expect(
        row.getByText(
          "Make yourself an editor? You won't be able to manage members or settings any more.",
        ),
      ).toBeTruthy();
      expect(document.activeElement).toBe(
        row.getByRole("button", { name: "Cancel" }),
      );
      expect(hub.requests.filter((r) => r.startsWith("PUT"))).toEqual([]);
      await user.keyboard("{Escape}");
      expect(row.getByRole("button", { name: "Change role" })).toBeTruthy();
      expect(manageRow("Alex N.")).toBeTruthy();

      await user.click(row.getByRole("button", { name: "Change role" }));
      await user.click(row.getByRole("button", { name: "Change role" }));
      await waitFor(() => {
        expect(hub.sent("PUT", `/api/v1/members/${ME.id}/role`)).toEqual([
          { role: "editor" },
        ]);
      });
    });

    it("puts the select back to Owner and says so on 409 last_owner", async () => {
      const user = setup();
      hub.members = [ALEX, MIRA];
      await ready("owner");
      await user.click(manage("Alex N."));
      const row = within(manageRow("Alex N."));
      const select = row.getByRole<HTMLSelectElement>("combobox", {
        name: "Role",
      });
      await user.selectOptions(select, "viewer");
      await user.click(row.getByRole("button", { name: "Change role" }));
      await screen.findByText(
        "Alex N. is the only owner. Make someone else an owner first.",
      );
      expect(select.value).toBe("owner");
      expect(manageRow("Alex N.")).toBeTruthy();
      expect(
        screen
          .getByText(
            "Alex N. is the only owner. Make someone else an owner first.",
          )
          .getAttribute("role"),
      ).toBe("alert");
    });

    it("closes the row and says so on 404 member_not_found", async () => {
      const user = setup();
      await ready("owner");
      await user.click(manage("Mira K."));
      hub.members = [ME];
      const row = within(manageRow("Mira K."));
      await user.selectOptions(
        row.getByRole("combobox", { name: "Role" }),
        "viewer",
      );
      await user.click(row.getByRole("button", { name: "Change role" }));
      await waitFor(() => {
        expect(screen.queryByText("Mira K.")).toBeNull();
      });
      expect(say()).toBe("Mira K. isn't a member any more.");
    });

    it("reads a 403 as §6.4 inside the row", async () => {
      const user = setup();
      hub.nowRole = "viewer";
      hub.roleAnswer = forbidden("owner");
      await ready("owner");
      await user.click(manage("Mira K."));
      const row = within(manageRow("Mira K."));
      await user.selectOptions(
        row.getByRole("combobox", { name: "Role" }),
        "viewer",
      );
      await user.click(row.getByRole("button", { name: "Change role" }));
      await screen.findAllByText(
        "Only owners can do this. Your role is now viewer.",
      );
    });
  });

  describe("resetting a sign-in", () => {
    it("asks first, then opens the result panel with the new link", async () => {
      const user = setup();
      await ready("owner");
      await user.click(manage("Mira K."));
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", {
          name: "Reset sign-in",
        }),
      );
      const row = within(manageRow("Mira K."));
      expect(
        row.getByText(
          "Reset Mira K.'s sign-in? Their token and sessions stop working now, and you'll get a new link to send them.",
        ),
      ).toBeTruthy();
      expect(document.activeElement).toBe(
        row.getByRole("button", { name: "Cancel" }),
      );
      expect(hub.requests.filter((r) => r.startsWith("POST"))).toEqual([]);

      await user.click(row.getByRole("button", { name: "Reset sign-in" }));
      const heading = await screen.findByRole("heading", {
        name: "New sign-in link for Mira K.",
      });
      expect(document.activeElement).toBe(heading);
      expect(hub.requests).toContain(
        `POST /api/v1/members/${MIRA.id}/sign-in-reset`,
      );
      expect(
        within(result()).getByText(
          "It works once, until Dec 20. Mira's old token and sessions have stopped working.",
        ),
      ).toBeTruthy();
      expect(within(result()).getByText(INVITE_LINK)).toBeTruthy();
      expect(say()).toBe("Mira K.'s sign-in was reset");
      expect(
        screen.queryByRole("group", { name: "Manage Mira K." }),
      ).toBeNull();
      await waitFor(() => {
        expect(
          screen.getByText("· new sign-in link sent, expires Dec 20", {
            exact: false,
          }),
        ).toBeTruthy();
      });
    });

    it("shows Resetting… while it is out", async () => {
      const user = setup();
      hub.resetAnswer = "never";
      await ready("owner");
      await user.click(manage("Mira K."));
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", {
          name: "Reset sign-in",
        }),
      );
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", {
          name: "Reset sign-in",
        }),
      );
      expect(
        within(manageRow("Mira K.")).getByRole("button", {
          name: "Resetting…",
        }),
      ).toBeTruthy();
    });
  });

  describe("removing", () => {
    it("asks first, with the hub's name, then removes, announces and focuses the next row's Manage", async () => {
      const user = setup();
      hub.invites = [];
      hub.members = [ME, MIRA, member("Zed Z.", "zed@acme.io", "viewer", 7)];
      await ready("owner");
      await user.click(manage("Mira K."));
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", { name: "Remove" }),
      );
      const row = within(manageRow("Mira K."));
      expect(
        row.getByText(
          "Remove Mira K. from hub.local? Their token and sessions stop working now. The audit log keeps what they did.",
        ),
      ).toBeTruthy();
      await user.click(row.getByRole("button", { name: "Remove" }));
      await waitFor(() => {
        expect(screen.queryByText("Mira K.")).toBeNull();
      });
      expect(say()).toBe("Mira K. was removed");
      expect(hub.requests).toContain(`DELETE /api/v1/members/${MIRA.id}`);
      expect(document.activeElement).toBe(manage("Zed Z."));
    });

    it("sends focus to the email field when no row follows", async () => {
      const user = setup();
      hub.invites = [];
      await ready("owner");
      await user.click(manage("Mira K."));
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", { name: "Remove" }),
      );
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", { name: "Remove" }),
      );
      await waitFor(() => {
        expect(screen.queryByText("Mira K.")).toBeNull();
      });
      expect(document.activeElement).toBe(emailField());
    });

    it("asks differently when it is you", async () => {
      const user = setup();
      await ready("owner");
      await user.click(manage("Alex N."));
      await user.click(
        within(manageRow("Alex N.")).getByRole("button", { name: "Remove" }),
      );
      expect(
        screen.getByText(
          "Remove yourself from hub.local? You'll be signed out.",
        ),
      ).toBeTruthy();
    });

    it("says why on 409 last_owner, in the row", async () => {
      const user = setup();
      hub.members = [ALEX, MIRA];
      await ready("owner");
      await user.click(manage("Alex N."));
      await user.click(
        within(manageRow("Alex N.")).getByRole("button", { name: "Remove" }),
      );
      await user.click(
        within(manageRow("Alex N.")).getByRole("button", { name: "Remove" }),
      );
      await screen.findByText(
        "Alex N. is the only owner. Make someone else an owner first.",
      );
      expect(manageRow("Alex N.")).toBeTruthy();
    });

    it("Cancel and Esc go back to the buttons", async () => {
      const user = setup();
      await ready("owner");
      await user.click(manage("Mira K."));
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", { name: "Remove" }),
      );
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", { name: "Cancel" }),
      );
      expect(
        within(manageRow("Mira K.")).getByRole("button", { name: "Remove" }),
      ).toBeTruthy();
      expect(document.activeElement).toBe(
        within(manageRow("Mira K.")).getByRole("button", { name: "Remove" }),
      );
      expect(hub.requests.filter((r) => r.startsWith("DELETE"))).toEqual([]);
    });
  });

  describe("a pending invite", () => {
    it("offers Invite again, which replaces the invite and opens the result", async () => {
      const user = setup();
      hub.invites = [invite("jonas@acme.io", { role: "editor" }, 3)];
      await ready("owner");
      await user.click(
        screen.getByRole("button", {
          name: "Manage the invite for jonas@acme.io",
        }),
      );
      await user.click(screen.getByRole("button", { name: "Invite again" }));
      await screen.findByRole("heading", {
        name: /Invite for jonas@acme.io created/,
      });
      expect(hub.sent("POST", "/api/v1/invites")).toEqual([
        { email: "jonas@acme.io", role: "editor" },
      ]);
    });

    it("asks before withdrawing, then withdraws and announces", async () => {
      const user = setup();
      await ready("owner");
      await user.click(
        screen.getByRole("button", {
          name: "Manage the invite for jonas@acme.io",
        }),
      );
      await user.click(screen.getByRole("button", { name: "Withdraw invite" }));
      expect(
        screen.getByText(
          "Withdraw the invite for jonas@acme.io? The link stops working now.",
        ),
      ).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Withdraw" }));
      await waitFor(() => {
        expect(screen.queryByText("jonas@acme.io")).toBeNull();
      });
      expect(hub.requests).toContain(
        `DELETE /api/v1/invites/${invite("x", {}, 3).id}`,
      );
      expect(say()).toBe("The invite for jonas@acme.io was withdrawn");
    });
  });
});

describe("what each role sees (spec §6.2)", () => {
  it("gives an owner the invite row and Manage", async () => {
    await ready("owner");
    expect(emailField()).toBeTruthy();
    expect(manage("Mira K.")).toBeTruthy();
    expect(screen.queryByText(/Only owners can change these/)).toBeNull();
  });

  it("gives the operator, as an owner, the same", async () => {
    await ready();
    expect(emailField()).toBeTruthy();
    expect(manage("Mira K.")).toBeTruthy();
  });

  it.each([
    ["editor", "an editor"],
    ["viewer", "a viewer"],
  ] as const)(
    "shows %s the list and the note, with no invite row and no Manage",
    async (role, article) => {
      await ready(role);
      expect(screen.getByText("Mira K.")).toBeTruthy();
      expect(screen.getByText("Viewer · invited")).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Invite as/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Manage/ })).toBeNull();
      expect(
        screen.getByText(`Only owners can change these. You're ${article}.`),
      ).toBeTruthy();
      expect(await violations()).toEqual([]);
    },
  );

  it("closes an open manage row when the role drops, and says so", async () => {
    const user = setup();
    const { live } = await ready("owner");
    await user.click(manage("Mira K."));
    live.set(asRole("viewer", "Alex N."));
    await waitFor(() => {
      expect(
        screen.queryByRole("group", { name: "Manage Mira K." }),
      ).toBeNull();
    });
    expect(screen.queryByRole("button", { name: /^Manage/ })).toBeNull();
    expect(say()).toBe("Your role is now viewer. Editing was closed.");
  });
});

describe("a single-user hub (spec §1.1)", () => {
  it("leaves Members out of the sub-nav and sends its address to General", async () => {
    hub.settings = { ...hub.settings, singleUser: true };
    const { router } = await open();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/general");
    });
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["General", "Pairing and tokens", "Notifications"]);
  });

  it("lists the four sections in the board's order on a hub with members", async () => {
    await ready("viewer");
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["General", "Pairing and tokens", "Members", "Notifications"]);
    expect(
      within(nav)
        .getByRole("link", { name: "Members" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });
});

describe("accessibility (spec §9)", () => {
  it.each(["light", "dark"])(
    "has no violations in the %s theme: list, result, manage row, question and errors",
    async (theme) => {
      document.documentElement.dataset["theme"] = theme;
      const user = setup();
      await ready("owner");
      expect(await violations()).toEqual([]);

      await invites(user);
      expect(await violations()).toEqual([]);
      await user.click(within(result()).getByRole("button", { name: "Done" }));

      await user.click(manage("Mira K."));
      expect(await violations()).toEqual([]);
      await user.click(
        within(manageRow("Mira K.")).getByRole("button", { name: "Remove" }),
      );
      expect(await violations()).toEqual([]);
      await user.keyboard("{Escape}{Escape}");

      await user.click(inviteButton());
      expect(await violations()).toEqual([]);
      delete document.documentElement.dataset["theme"];
    },
  );

  it("has no violations on the empty list", async () => {
    hub.members = [];
    hub.invites = [];
    await open();
    await screen.findByText(/No one has joined yet/);
    expect(await violations()).toEqual([]);
  });
});
