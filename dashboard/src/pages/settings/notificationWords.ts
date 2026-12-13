import type {
  NotificationChannel,
  NotificationChannelName,
  NotificationKind,
} from "@koopla/spec/types";

/** A channel's name as people say it. */
export const CHANNEL_NAME: Record<NotificationChannelName, string> = {
  email: "Email",
  slack: "Slack",
  webhook: "Webhook",
};

/** The switch's accessible name (spec §4.1). */
export const SWITCH_LABEL: Record<NotificationChannelName, string> = {
  email: "Send notifications by email",
  slack: "Send notifications to Slack",
  webhook: "Send notifications to a webhook",
};

/** The URL field's label and placeholder, for Slack and the webhook (spec §4.3). */
export const URL_FIELD: Record<
  Exclude<NotificationChannelName, "email">,
  { label: string; placeholder: string; short: string }
> = {
  slack: {
    label: "Slack incoming webhook URL",
    placeholder: "https://hooks.slack.com/services/…",
    short: "a Slack incoming webhook URL",
  },
  webhook: {
    label: "Webhook URL",
    placeholder: "https://alerts.example.com/koopla",
    short: "a URL",
  },
};

export interface KindWords {
  kind: NotificationKind;
  /** The matrix row's title (the board's). */
  title: string;
  /** Its subline (spec §4.1). */
  subline: string;
  /** In a checkbox's name: "Email: a contract breaks". */
  inName: string;
  /** In what the live region says: "sends contract breaks". */
  said: string;
}

/** The two kinds, in the order the matrix lists them (ADR-0037 §6). */
export const KINDS: readonly KindWords[] = [
  {
    kind: "contract_broke",
    title: "A contract breaks",
    subline:
      "An app publishes a contract that breaks a rule. The hub pauses it.",
    inName: "a contract breaks",
    said: "contract breaks",
  },
  {
    kind: "rule_failing",
    title: "A rule keeps failing",
    subline: "More than 5 failed calls in 10 minutes",
    inName: "a rule keeps failing",
    said: "rule failures",
  },
];

/** What the live region says after a save: "Slack: on, sends contract breaks". */
export function savedWords(
  channel: NotificationChannelName,
  enabled: boolean,
  kinds: readonly NotificationKind[],
): string {
  const name = CHANNEL_NAME[channel];
  if (!enabled) return `${name}: off`;
  const sent = KINDS.filter((k) => kinds.includes(k.kind)).map((k) => k.said);
  return `${name}: on, sends ${sent.length === 0 ? "nothing" : sent.join(" and ")}`;
}

/** Why a delivery failed, in the words of the audit webhook's table (§4.2). */
export function whyFailed(lastError: string | null): string {
  switch (lastError) {
    case "unreachable":
      return "the endpoint didn't answer";
    case "timeout":
      return "the endpoint took longer than 10 s to answer";
    case "http_status":
      return "the endpoint answered with an HTTP error";
    case "url_not_allowed":
      return "the hub isn't allowed to call this address";
    case "not_configured":
      return "this hub can't send by this channel any more";
    case "mail_refused":
      return "the mail server refused it";
    default:
      return lastError ?? "the endpoint didn't answer";
  }
}

/** "3 owners and editors": the people email reaches. */
export function recipientsWords(count: number): string {
  return count === 1
    ? "1 owner or editor"
    : `${String(count)} owners and editors`;
}

/** The origin as the API sends it, ending "/…" so the path is clearly left out. */
export function shownOrigin(channel: NotificationChannel): string {
  return `${channel.origin ?? ""}/…`;
}
