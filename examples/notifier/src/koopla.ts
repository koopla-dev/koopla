// The notifier joins the hub here: it serves one action, show_notification,
// over the WebSocket it keeps open to the hub. Nothing here imports Electron,
// so the tests run it on Node. src/env.ts loads .env.local before this runs.
import { readFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { koopla, type Call } from "@koopla/sdk";
import { z } from "zod";

/** What show_notification takes. koopla.json's input schema describes it too. */
export const ShowNotificationInput = z.object({
  title: z.string().min(1).max(200),
  body: z.string().max(1000),
});

export type ShowNotificationInput = z.infer<typeof ShowNotificationInput>;

/** A notification the window lists, newest first. */
export interface Received extends ShowNotificationInput {
  /** The call that showed it. */
  readonly call: string;
  /** When it arrived, as an ISO 8601 timestamp. */
  readonly at: string;
}

/** One line of the outbox: a call as it arrived, for the end-to-end test. */
export interface OutboxEntry {
  readonly id: string;
  readonly attempt: number;
  readonly input: ShowNotificationInput;
}

/** How many call ids the notifier remembers, to show each call once. */
export const rememberedCalls = 1000;

export interface NotificationsOptions {
  /** Where each call is appended as one JSON line, when set. */
  readonly outbox?: string | undefined;
  /** The clock for each notification's `at`. Tests pass a fixed one. */
  readonly now?: () => Date;
}

/**
 * The notifications. The hub sends the same call id on every attempt, so a
 * call that arrives again shows nothing more.
 */
export class Notifications {
  private readonly shown = new Set<string>();
  private readonly listeners = new Set<(notification: Received) => void>();

  constructor(private readonly options: NotificationsOptions = {}) {}

  /** Calls listener with each notification to show. Returns its removal. */
  onShow(listener: (notification: Received) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Shows the call's notification, unless it already did. */
  async take(
    input: ShowNotificationInput,
    call: Pick<Call, "id" | "attempt">,
  ): Promise<{ shown: boolean }> {
    const { outbox, now = () => new Date() } = this.options;
    if (outbox !== undefined) {
      const entry: OutboxEntry = { id: call.id, attempt: call.attempt, input };
      await appendFile(outbox, `${JSON.stringify(entry)}\n`, "utf8");
    }
    if (!this.shown.has(call.id)) {
      this.remember(call.id);
      const notification = { ...input, call: call.id, at: now().toISOString() };
      for (const listener of this.listeners) listener(notification);
    }
    return { shown: true };
  }

  private remember(id: string): void {
    this.shown.add(id);
    if (this.shown.size > rememberedCalls) {
      const [oldest] = this.shown;
      if (oldest !== undefined) this.shown.delete(oldest);
    }
  }
}

// The end-to-end test reads each call from NOTIFIER_OUTBOX. Empty is unset.
const outbox = process.env["NOTIFIER_OUTBOX"];
export const notifications = new Notifications({
  outbox: outbox === "" ? undefined : outbox,
});

// koopla.json is read beside this file, because a packaged app's working
// directory isn't its folder. KOOPLA_HUB and KOOPLA_TOKEN set the rest.
const manifest = JSON.parse(
  readFileSync(new URL("../koopla.json", import.meta.url), "utf8"),
) as unknown;

export const app = koopla({ name: "notifier", manifest });

// actions other apps can call
app.action("show_notification", ShowNotificationInput, (input, call) =>
  notifications.take(input, call),
);
