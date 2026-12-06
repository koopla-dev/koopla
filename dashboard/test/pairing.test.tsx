// The pairing card outside Settings (ADR-0012 §6): Apps and Overview show the
// card Settings shows, with its own live region. The card's states are tested
// in settings.test.tsx; opening and closing it from Apps in apps.test.tsx.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anApp } from "./data.js";
import { FakeHubApi } from "./hub-api.js";
import { renderDashboard } from "./render.js";

let hub: FakeHubApi;

beforeEach(() => {
  hub = new FakeHubApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const card = () =>
  within(screen.getByRole("region", { name: "Pair a new app" }));
const status = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";

async function createOnApps() {
  const user = userEvent.setup();
  const view = await renderDashboard({
    path: "/apps?pair=true",
    apps: [anApp("shop")],
    api: hub.handle,
  });
  await user.click(card().getByRole("button", { name: "Create pairing code" }));
  await card().findByText("KPL-7Q4-M2X");
  return view;
}

describe("the pairing card on Apps", () => {
  it("announces a new code in its own live region", async () => {
    await createOnApps();
    await waitFor(() => {
      expect(status()).toBe(
        "Pairing code K P L - 7 Q 4 - M 2 X created. It expires in 10 minutes.",
      );
    });
  });

  it("shows Used when the stream says the code was used", async () => {
    const { queryClient } = await createOnApps();
    const [id] = hub.codes.keys();
    if (id === undefined) throw new Error("no code");
    hub.use(id, "notes", new Date(2026, 11, 6, 15, 22).toISOString());
    // What a pairing-codes message does.
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["pairing-codes"] }),
    );
    expect(await card().findByText(/Used by notes at 15:22/)).toBeTruthy();
    await waitFor(() => {
      expect(status()).toBe("notes paired. Its token is in the list.");
    });
  });

  it("keeps the code on Settings and Overview while the dashboard is open", async () => {
    const { router } = await createOnApps();
    await act(() => router.navigate({ to: "/settings/pairing" }));
    expect(await card().findByText("KPL-7Q4-M2X")).toBeTruthy();
    await act(() => router.navigate({ to: "/apps", search: { pair: true } }));
    expect(await card().findByText("KPL-7Q4-M2X")).toBeTruthy();
  });
});

describe("the pairing card on Overview", () => {
  it("shows under No apps yet, without a Close button", async () => {
    await renderDashboard({ path: "/", apps: [], api: hub.handle });
    expect(
      await screen.findByRole("heading", { name: "No apps yet" }),
    ).toBeTruthy();
    expect(
      card().getByRole("button", { name: "Create pairing code" }),
    ).toBeTruthy();
    expect(card().queryByRole("button", { name: "Close pairing panel" })).toBe(
      null,
    );
  });
});
