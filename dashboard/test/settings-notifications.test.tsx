// Settings › Notifications (design/specs/dashboard-settings.md §4, §6.2,
// §6.4), on the whole dashboard with a fake hub API.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem } from "./hub-api.js";
import {
  channel,
  FakeMembersApi,
  forbidden,
  invite,
  member,
} from "./members-api.js";
import { asRole, renderDashboard } from "./render.js";

let hub: FakeMembersApi;

const SLACK = "https://hooks.slack.com";
const SECRET_URL = `${SLACK}/services/T0/B0/xoxb-secret-key`;

beforeEach(() => {
  hub = new FakeMembersApi();
  hub.members = [
    member("Alex N.", "alex@acme.io", "owner", 1),
    member("Mira K.", "mira@acme.io", "editor", 2),
    member("Jo V.", "jo@acme.io", "viewer", 3),
  ];
  hub.invites = [invite("jonas@acme.io")];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (role?: "viewer" | "editor" | "owner") =>
  renderDashboard({
    path: "/settings/notifications",
    api: hub.handle,
    ...(role && { status: asRole(role) }),
  });

const ready = async (role?: "viewer" | "editor" | "owner") => {
  const view = await open(role);
  await screen.findByRole("table", { name: "What each channel sends" });
  return view;
};

const slackOn = (patch = {}) =>
  channel("slack", {
    enabled: true,
    configured: true,
    origin: SLACK,
    state: "live",
    ...patch,
  });

const switchOf = (name: string) =>
  screen.getByRole("switch", { name: `Send notifications ${name}` });
const email = () => switchOf("by email");
const slack = () => switchOf("to Slack");
const webhook = () => switchOf("to a webhook");
const box = (name: string) => screen.getByRole("checkbox", { name });
const say = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
const puts = (name: string) => hub.sent("PUT", `/api/v1/notifications/${name}`);
/** The row of a channel: its list item. */
const row = (name: string) => {
  const li = screen.getByText(name, { selector: "span" }).closest("li");
  if (!li) throw new Error(`no row for ${name}`);
  return within(li);
};

async function violations(): Promise<string[]> {
  const run = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false } },
  });
  return run.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

describe("the layout (spec §4.1)", () => {
  it("has the header line, three channels with switches and a two-kind matrix", async () => {
    await ready("owner");
    expect(
      screen.getByRole("heading", { level: 2, name: "Notifications" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Choose where alerts go and what each channel sends. Email goes to every owner and editor.",
      ),
    ).toBeTruthy();
    expect(email().getAttribute("aria-checked")).toBe("false");
    expect(slack().getAttribute("aria-checked")).toBe("false");
    expect(webhook().getAttribute("aria-checked")).toBe("false");

    const table = screen.getByRole("table", {
      name: "What each channel sends",
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["What to send", "Email", "Slack", "Webhook"]);
    expect(
      within(table)
        .getAllByRole("rowheader")
        .map((c) => c.textContent),
    ).toEqual([
      "A contract breaksAn app publishes a contract that breaks a rule. The hub pauses it.",
      "A rule keeps failingMore than 5 failed calls in 10 minutes",
    ]);
    for (const channelName of ["Email", "Slack", "Webhook"])
      for (const kind of ["a contract breaks", "a rule keeps failing"])
        expect(box(`${channelName}: ${kind}`)).toBeTruthy();
  });

  it("leaves out the rows that aren't built", async () => {
    await ready("owner");
    for (const gone of ["An app goes offline", "Weekly summary", "Hub updates"])
      expect(screen.queryByText(gone)).toBeNull();
  });

  it("ticks what each channel sends", async () => {
    hub.channels = [
      channel("email", { configured: true, kinds: ["contract_broke"] }),
      slackOn({ kinds: ["rule_failing"] }),
      channel("webhook", { kinds: [] }),
    ];
    await ready("owner");
    const ticked = ["Email", "Slack", "Webhook"].flatMap((c) =>
      ["a contract breaks", "a rule keeps failing"].map(
        (k) =>
          `${c}: ${k}=${String((box(`${c}: ${k}`) as HTMLInputElement).checked)}`,
      ),
    );
    expect(ticked).toEqual([
      "Email: a contract breaks=true",
      "Email: a rule keeps failing=false",
      "Slack: a contract breaks=false",
      "Slack: a rule keeps failing=true",
      "Webhook: a contract breaks=false",
      "Webhook: a rule keeps failing=false",
    ]);
  });
});

describe("each channel's status line (spec §4.2)", () => {
  it("email without SMTP says how to set it up, and has no switch", async () => {
    hub.channels = [channel("email"), channel("slack"), channel("webhook")];
    await ready("owner");
    expect(
      row("Email").getByText(/Not set up\. Start koopla-hub with/).textContent,
    ).toBe(
      "Not set up. Start koopla-hub with KOOPLA_SMTP_URL and KOOPLA_SMTP_FROM to send email.",
    );
    expect(row("Email").getByText("KOOPLA_SMTP_URL").tagName).toBe("CODE");
    expect(row("Email").getByText("KOOPLA_SMTP_FROM").tagName).toBe("CODE");
    expect(
      screen.queryByRole("switch", { name: "Send notifications by email" }),
    ).toBeNull();
  });

  it("email off says who it would go to", async () => {
    await ready("owner");
    expect(
      row("Email").getByText(
        "Off. Would go to 2 owners and editors, from koopla@acme.io.",
      ),
    ).toBeTruthy();
  });

  it("email on says who it goes to, counting current owners and editors", async () => {
    hub.channels = [
      channel("email", { configured: true, enabled: true, state: "live" }),
      channel("slack"),
      channel("webhook"),
    ];
    await ready("owner");
    expect(
      row("Email").getByText("To 2 owners and editors, from koopla@acme.io."),
    ).toBeTruthy();
  });

  it("email on with no owner or editor says so", async () => {
    hub.members = [member("Jo V.", "jo@acme.io", "viewer", 3)];
    hub.channels = [
      channel("email", { configured: true, enabled: true, state: "live" }),
      channel("slack"),
      channel("webhook"),
    ];
    await ready("owner");
    expect(
      row("Email").getByText("On, but no owner or editor has joined yet."),
    ).toBeTruthy();
  });

  it("titles the tab with the section's name", async () => {
    await ready("owner");
    await waitFor(() => {
      expect(document.title).toBe(
        "Notifications · Settings · hub.local · Koopla",
      );
    });
  });

  it("an open URL field says only Off, and so does a role that can't turn the channel on", async () => {
    const user = userEvent.setup();
    await ready("owner");
    await user.click(slack());
    expect(row("Slack").queryByText(/Turn it on to add/)).toBeNull();
    expect(row("Slack").getByText("Off.")).toBeTruthy();
    cleanup();
    await ready("editor");
    expect(row("Slack").getByText("Off.")).toBeTruthy();
    expect(row("Webhook").queryByText(/Turn it on/)).toBeNull();
  });

  it("Slack and the webhook, never set, say how to turn them on", async () => {
    await ready("owner");
    expect(
      row("Slack").getByText(
        "Off. Turn it on to add a Slack incoming webhook URL.",
      ),
    ).toBeTruthy();
    expect(
      row("Webhook").getByText("Off. Turn it on to add a URL."),
    ).toBeTruthy();
    expect(
      row("Slack").queryByRole("button", { name: /Change URL/ }),
    ).toBeNull();
  });

  it("an off channel with a saved URL shows its origin and Change URL", async () => {
    hub.channels = [
      channel("email", { configured: true }),
      channel("slack", { configured: true, origin: SLACK }),
      channel("webhook"),
    ];
    await ready("owner");
    expect(
      row("Slack").getByText(`Off. Sends to ${SLACK}/… when on.`, {
        exact: false,
      }),
    ).toBeTruthy();
    expect(
      row("Slack").getByRole("button", { name: "Change URL for Slack" }),
    ).toBeTruthy();
  });

  it("an on channel shows a still dot, where it sends and Change URL", async () => {
    hub.channels = [
      channel("email", { configured: true }),
      slackOn(),
      channel("webhook"),
    ];
    await ready("owner");
    expect(
      row("Slack").getByText(`Sending to ${SLACK}/…`, { exact: false }),
    ).toBeTruthy();
    expect(
      row("Slack").getByRole("button", { name: "Change URL for Slack" }),
    ).toBeTruthy();
  });

  it.each([
    ["unreachable", "the endpoint didn't answer"],
    ["timeout", "the endpoint took longer than 10 s to answer"],
    ["http_status", "the endpoint answered with an HTTP error"],
    ["url_not_allowed", "the hub isn't allowed to call this address"],
    ["not_configured", "this hub can't send by this channel any more"],
    ["mail_refused", "the mail server refused it"],
  ])("a failing channel says why: %s", async (lastError, why) => {
    hub.channels = [
      channel("email", { configured: true }),
      slackOn({ state: "failing", lastError }),
      channel("webhook"),
    ];
    await ready("owner");
    const line = row("Slack").getByText(
      `Last alert couldn't be delivered: ${why}. The hub keeps retrying for 24 hours.`,
    );
    expect(line.className).toContain("text-status-danger");
  });

  it("the webhook says how it is signed, with the endpoint id in mono", async () => {
    await ready("owner");
    expect(
      row("Webhook").getByText(/Signed like the audit webhook/).textContent,
    ).toBe(
      "Signed like the audit webhook, with the endpoint id koopla:notifications.",
    );
    expect(row("Webhook").getByText("koopla:notifications").tagName).toBe(
      "CODE",
    );
  });

  it("a channel on with no kinds sends nothing, and says so", async () => {
    hub.channels = [
      channel("email", { configured: true }),
      slackOn({ kinds: [] }),
      channel("webhook"),
    ];
    await ready("owner");
    expect(
      row("Slack").getByText("· sends nothing: tick a kind below", {
        exact: false,
      }).className,
    ).toContain("text-status-warning");
  });
});

describe("turning a channel on and off (spec §4.3, §4.4)", () => {
  it("email sends its enabled and kinds at once and announces it", async () => {
    const user = userEvent.setup();
    await ready("owner");
    await user.click(email());
    await waitFor(() => {
      expect(email().getAttribute("aria-checked")).toBe("true");
    });
    expect(puts("email")).toEqual([
      { enabled: true, kinds: ["contract_broke", "rule_failing"] },
    ]);
    expect(say()).toBe("Email: on, sends contract breaks and rule failures");
    await user.click(email());
    await waitFor(() => {
      expect(email().getAttribute("aria-checked")).toBe("false");
    });
    expect(say()).toBe("Email: off");
  });

  it("a saved Slack URL turns on without a URL in the request", async () => {
    const user = userEvent.setup();
    hub.channels = [
      channel("email", { configured: true }),
      channel("slack", {
        configured: true,
        origin: SLACK,
        kinds: ["contract_broke"],
      }),
      channel("webhook"),
    ];
    await ready("owner");
    await user.click(slack());
    await waitFor(() => {
      expect(slack().getAttribute("aria-checked")).toBe("true");
    });
    expect(puts("slack")).toEqual([
      { enabled: true, kinds: ["contract_broke"] },
    ]);
    expect(say()).toBe("Slack: on, sends contract breaks");
  });

  it("asks for the URL first when none is saved, then starts sending", async () => {
    const user = userEvent.setup();
    await ready("owner");
    await user.click(slack());
    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Slack incoming webhook URL",
    });
    expect(field.placeholder).toBe("https://hooks.slack.com/services/…");
    expect(document.activeElement).toBe(field);
    expect(slack().getAttribute("aria-checked")).toBe("true");
    expect(puts("slack")).toEqual([]);

    await user.type(field, SECRET_URL);
    await user.click(screen.getByRole("button", { name: "Start sending" }));
    await waitFor(() => {
      expect(
        row("Slack").getByText(`Sending to ${SLACK}/…`, { exact: false }),
      ).toBeTruthy();
    });
    expect(puts("slack")).toEqual([
      {
        enabled: true,
        kinds: ["contract_broke", "rule_failing"],
        url: SECRET_URL,
      },
    ]);
    expect(
      screen.queryByRole("textbox", { name: "Slack incoming webhook URL" }),
    ).toBeNull();
    expect(say()).toBe("Slack: on, sends contract breaks and rule failures");
  });

  it("turning it back off before saving drops the field", async () => {
    const user = userEvent.setup();
    await ready("owner");
    await user.click(webhook());
    expect(screen.getByRole("textbox", { name: "Webhook URL" })).toBeTruthy();
    await user.click(webhook());
    expect(screen.queryByRole("textbox", { name: "Webhook URL" })).toBeNull();
    expect(webhook().getAttribute("aria-checked")).toBe("false");
    expect(puts("webhook")).toEqual([]);
  });

  it("checks the URL before sending: Slack wants https, the webhook takes http or https", async () => {
    const user = userEvent.setup();
    await ready("owner");
    await user.click(slack());
    const field = screen.getByRole("textbox", {
      name: "Slack incoming webhook URL",
    });
    await user.type(field, "http://hooks.slack.com/x");
    await user.click(screen.getByRole("button", { name: "Start sending" }));
    expect(screen.getByText("Slack URLs start with https://.")).toBeTruthy();
    // Slack's error already says it: the plain-http note is the webhook's.
    expect(screen.queryByText(/plain http only on localhost/)).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(puts("slack")).toEqual([]);

    await user.click(webhook());
    const other = screen.getByRole("textbox", { name: "Webhook URL" });
    await user.type(other, "ftp://alerts.example.com");
    await user.click(
      row("Webhook").getByRole("button", { name: "Start sending" }),
    );
    expect(
      screen.getByText(
        "Enter a full address that starts with https:// or http://.",
      ),
    ).toBeTruthy();
    await user.clear(other);
    await user.type(other, "http://alerts.example.com/koopla");
    expect(
      screen.getAllByText(/plain http only on localhost/).length,
    ).toBeGreaterThan(0);
  });

  it("Change URL opens an empty field and saves the new URL, keeping the channel on", async () => {
    const user = userEvent.setup();
    hub.channels = [
      channel("email", { configured: true }),
      slackOn(),
      channel("webhook"),
    ];
    await ready("owner");
    await user.click(
      row("Slack").getByRole("button", { name: "Change URL for Slack" }),
    );
    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Slack incoming webhook URL",
    });
    expect(field.value).toBe("");
    expect(
      screen.getByText(
        "Paste a new URL. The current one stays until you save.",
      ),
    ).toBeTruthy();
    await user.type(field, "https://hooks.slack.com/services/new");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: "Slack incoming webhook URL" }),
      ).toBeNull();
    });
    expect(puts("slack")).toEqual([
      {
        enabled: true,
        kinds: ["contract_broke", "rule_failing"],
        url: "https://hooks.slack.com/services/new",
      },
    ]);
  });

  it("Cancel and Esc close the field and send nothing", async () => {
    const user = userEvent.setup();
    hub.channels = [
      channel("email", { configured: true }),
      slackOn(),
      channel("webhook"),
    ];
    await ready("owner");
    const change = row("Slack").getByRole("button", {
      name: "Change URL for Slack",
    });
    await user.click(change);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("textbox", { name: "Slack incoming webhook URL" }),
    ).toBeNull();
    expect(document.activeElement).toBe(change);
    await user.click(change);
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("textbox", { name: "Slack incoming webhook URL" }),
    ).toBeNull();
    expect(puts("slack")).toEqual([]);
  });

  it("never reads a URL back: it stays out of the page, the caches and storage", async () => {
    const user = userEvent.setup();
    const { queryClient } = await ready("owner");
    await user.click(slack());
    await user.type(
      screen.getByRole("textbox", { name: "Slack incoming webhook URL" }),
      SECRET_URL,
    );
    await user.click(screen.getByRole("button", { name: "Start sending" }));
    await screen.findByText(`Sending to ${SLACK}/…`, { exact: false });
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
    expect(held).not.toContain("xoxb-secret-key");
    expect(document.body.textContent).not.toContain("xoxb-secret-key");
    expect(window.localStorage).toHaveLength(0);
    expect(window.location.href).not.toContain("xoxb");
  });
});

describe("the matrix (spec §4.4)", () => {
  it("sends the channel's full enabled and kinds when a box is ticked or cleared", async () => {
    const user = userEvent.setup();
    hub.channels = [
      channel("email", { configured: true, kinds: ["contract_broke"] }),
      channel("slack"),
      channel("webhook"),
    ];
    await ready("owner");
    await user.click(box("Email: a rule keeps failing"));
    await waitFor(() => {
      expect(puts("email")).toHaveLength(1);
    });
    expect(puts("email")[0]).toEqual({
      enabled: false,
      kinds: ["contract_broke", "rule_failing"],
    });
    expect(say()).toBe("Email: off");
    await user.click(box("Email: a contract breaks"));
    await waitFor(() => {
      expect(puts("email")).toHaveLength(2);
    });
    expect(puts("email")[1]).toEqual({
      enabled: false,
      kinds: ["rule_failing"],
    });
  });

  it("keeps the new look and aria-disables only that channel while its save is out", async () => {
    const user = userEvent.setup();
    hub.channels = [
      channel("email", { configured: true }),
      slackOn(),
      channel("webhook"),
    ];
    hub.putChannelAnswer = "never";
    await ready("owner");
    await user.click(box("Slack: a contract breaks"));
    expect((box("Slack: a contract breaks") as HTMLInputElement).checked).toBe(
      false,
    );
    expect(slack().getAttribute("aria-disabled")).toBe("true");
    expect(box("Slack: a contract breaks").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(
      box("Slack: a rule keeps failing").getAttribute("aria-disabled"),
    ).toBe("true");
    expect(email().getAttribute("aria-disabled")).toBeNull();
    expect(
      box("Email: a contract breaks").getAttribute("aria-disabled"),
    ).toBeNull();
    await user.click(box("Slack: a rule keeps failing"));
    expect(puts("slack")).toHaveLength(1);
  });
});

describe("failures (spec §4.4)", () => {
  it("puts the control back and says why under the channel's row", async () => {
    const user = userEvent.setup();
    hub.channels = [
      channel("email", { configured: true }),
      channel("slack", { configured: true, origin: SLACK }),
      channel("webhook"),
    ];
    hub.putChannelAnswer = problem(500, "internal", "x", {
      title: "The store is busy",
    });
    await ready("owner");
    await user.click(slack());
    const alert = await within(
      screen
        .getByText("Slack", { selector: "span" })
        .closest("li") as HTMLElement,
    ).findByText("Couldn't save Slack. The store is busy");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(slack().getAttribute("aria-checked")).toBe("false");
    expect(slack().getAttribute("aria-disabled")).toBeNull();
  });

  it("says the network is down", async () => {
    const user = userEvent.setup();
    hub.putChannelAnswer = new TypeError("Failed to fetch");
    await ready("owner");
    await user.click(email());
    await screen.findByText("Couldn't reach the hub. Try again.");
    expect(email().getAttribute("aria-checked")).toBe("false");
  });

  it("turns Email into the Not set up line on 409 email_not_configured", async () => {
    const user = userEvent.setup();
    await ready("owner");
    hub.channels = [channel("email"), channel("slack"), channel("webhook")];
    await user.click(email());
    await screen.findByText("Email isn't set up on this hub.");
    expect(
      row("Email").getByText(/Not set up\. Start koopla-hub with/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("switch", { name: "Send notifications by email" }),
    ).toBeNull();
  });

  it("reads a 403 as §6.4, announces it and asks the connection to refresh", async () => {
    const user = userEvent.setup();
    hub.nowRole = "editor";
    hub.putChannelAnswer = forbidden("owner");
    const { live } = await ready("owner");
    await user.click(email());
    await screen.findAllByText(
      "Only owners can do this. Your role is now editor.",
    );
    expect(say()).toBe("Only owners can do this. Your role is now editor.");
    expect(live.retryNow).toHaveBeenCalled();
  });
});

describe("loading and errors (spec §4.5)", () => {
  it("shows the header at once, busy, and three skeleton rows after 300 ms", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    hub.notificationsAnswer = "never";
    await open("owner");
    const region = await screen.findByRole("region", { name: "Notifications" });
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(region.querySelectorAll('[aria-hidden="true"]').length).toBe(0);
    await vi.advanceTimersByTimeAsync(400);
    await waitFor(() => {
      expect(
        region.querySelectorAll('[aria-hidden="true"]').length,
      ).toBeGreaterThan(0);
    });
    expect(await violations()).toEqual([]);
  });

  it("shows the error and Retry in place of the rows", async () => {
    const user = userEvent.setup();
    hub.notificationsAnswer = problem(403, "forbidden", "Not for you.", {
      role: "viewer",
    });
    await open("owner");
    await screen.findByText("Couldn't load the notifications.");
    expect(screen.getByText("Not for you.")).toBeTruthy();
    expect(await violations()).toEqual([]);
    hub.notificationsAnswer = undefined;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("table", { name: "What each channel sends" });
  });
});

describe("what each role sees (spec §6.2)", () => {
  it.each([
    ["editor", "an editor"],
    ["viewer", "a viewer"],
  ] as const)(
    "shows %s On or Off, ✓ or –, the note and no controls",
    async (role, article) => {
      hub.channels = [
        channel("email", { configured: true }),
        slackOn({ kinds: ["contract_broke"] }),
        channel("webhook", { kinds: [] }),
      ];
      await ready(role);
      expect(screen.queryByRole("switch")).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: /Change URL/ })).toBeNull();
      expect(row("Email").getByText("Off")).toBeTruthy();
      expect(row("Slack").getByText("On")).toBeTruthy();
      expect(
        screen.getByText(`Only owners can change these. You're ${article}.`),
      ).toBeTruthy();
      // The status line stays: where it sends.
      expect(
        row("Slack").getByText(`Sending to ${SLACK}/…`, { exact: false }),
      ).toBeTruthy();

      const table = within(
        screen.getByRole("table", { name: "What each channel sends" }),
      );
      const cells = table
        .getAllByRole("row")
        .slice(1)
        .map((r) =>
          within(r)
            .getAllByRole("cell")
            .map((c) => c.textContent),
        );
      expect(cells).toEqual([
        ["✓sends", "✓sends", "–doesn't send"],
        ["✓sends", "–doesn't send", "–doesn't send"],
      ]);
      expect(await violations()).toEqual([]);
    },
  );

  it("shows no On or Off for an email channel that can't be set up", async () => {
    hub.channels = [channel("email"), channel("slack"), channel("webhook")];
    await ready("viewer");
    expect(row("Email").queryByText("Off")).toBeNull();
    expect(row("Email").getByText(/Not set up/)).toBeTruthy();
  });

  it("gives an owner and the operator the controls and no note", async () => {
    await ready("owner");
    expect(email()).toBeTruthy();
    expect(screen.queryByText(/Only owners can change these/)).toBeNull();
    cleanup();
    await ready();
    expect(email()).toBeTruthy();
  });

  it("follows a role that drops during the visit, and says so", async () => {
    const { live } = await ready("owner");
    live.set(asRole("viewer"));
    await waitFor(() => {
      expect(screen.queryByRole("switch")).toBeNull();
    });
    expect(say()).toBe("Your role is now viewer. Editing was closed.");
  });
});

describe("accessibility (spec §9)", () => {
  it.each(["light", "dark"])(
    "has no violations in the %s theme: off, on, failing, and with a URL field",
    async (theme) => {
      document.documentElement.dataset["theme"] = theme;
      const user = userEvent.setup();
      hub.channels = [
        channel("email", { configured: true, enabled: true, state: "live" }),
        channel("slack"),
        channel("webhook", {
          enabled: true,
          configured: true,
          origin: "https://alerts.example.com",
          state: "failing",
          lastError: "timeout",
        }),
      ];
      await ready("owner");
      expect(await violations()).toEqual([]);
      await user.click(slack());
      await user.type(
        screen.getByRole("textbox", { name: "Slack incoming webhook URL" }),
        "http://x",
      );
      await user.click(screen.getByRole("button", { name: "Start sending" }));
      expect(await violations()).toEqual([]);
      delete document.documentElement.dataset["theme"];
    },
  );
});
