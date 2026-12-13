import type {
  NotificationChannel,
  NotificationChannelRequest,
} from "@koopla/spec/types";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Switch } from "./Switch.js";
import {
  CHANNEL_NAME,
  recipientsWords,
  shownOrigin,
  SWITCH_LABEL,
  URL_FIELD,
  whyFailed,
} from "./notificationWords.js";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether a URL has the scheme and a host, for the given schemes. */
function validUrl(url: string, schemes: readonly string[]): boolean {
  try {
    const u = new URL(url);
    return schemes.includes(u.protocol) && u.host !== "";
  } catch {
    return false;
  }
}

/** Plain http to anything but localhost: the hub refuses it unless told. */
function plainHttp(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" && !LOCAL.has(u.hostname);
  } catch {
    return false;
  }
}

const MONO = "font-mono text-12 text-text-secondary";

interface ChannelRowProps {
  /** The channel as the person sees it: a save in flight already applied. */
  channel: NotificationChannel;
  /** A save of this channel is in flight. */
  busy: boolean;
  owner: boolean;
  /** Owners and editors now: who email reaches. Unknown until members load. */
  recipients: number | undefined;
  /** The address email is sent from. */
  from: string | null;
  /** Email can't be set up here: no SMTP, or a 409 said so. */
  emailMissing: boolean;
  /** Why the last save failed, under the row. */
  error: string | undefined;
  /** Saves the channel. True once it is saved. */
  save: (request: NotificationChannelRequest) => Promise<boolean>;
}

/**
 * One channel of the Notifications card (SettingsNotifications.dc.html;
 * design/specs/dashboard-settings.md §4.1–§4.3): its name, its status line,
 * its switch, and for Slack and the webhook the URL field. The URL is
 * write-only: it is held in this component's state until it is sent, and
 * the hub only ever shows its origin.
 */
export function ChannelRow({
  channel,
  busy,
  owner,
  recipients,
  from,
  emailMissing,
  error,
  save,
}: ChannelRowProps) {
  const name = channel.channel;
  const words = CHANNEL_NAME[name];
  // "first": turned on with no URL saved. "change": Change URL.
  const [editing, setEditing] = useState<"first" | "change">();
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const switchButton = useRef<HTMLButtonElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const [focusField, setFocusField] = useState(0);
  const ids = {
    field: useId(),
    invalid: useId(),
    note: useId(),
    help: useId(),
  };

  useEffect(() => {
    if (focusField > 0) field.current?.focus();
  }, [focusField]);

  const isEmail = name === "email";
  const configured = isEmail
    ? !emailMissing && channel.configured
    : channel.configured;
  const on = channel.enabled || editing === "first";
  const failing = channel.enabled && channel.state === "failing";
  const nothing = channel.enabled && channel.kinds.length === 0;
  const fieldWords = isEmail ? undefined : URL_FIELD[name];

  const toggle = () => {
    if (channel.enabled) {
      void save({ enabled: false, kinds: channel.kinds });
    } else if (editing === "first") {
      setEditing(undefined);
      setDraft("");
      setInvalid(false);
    } else if (isEmail || channel.configured) {
      void save({ enabled: true, kinds: channel.kinds });
    } else {
      setEditing("first");
      setFocusField((n) => n + 1);
    }
  };

  const submit = async () => {
    if (busy || isEmail) return;
    const url = draft.trim();
    const ok =
      name === "slack"
        ? validUrl(url, ["https:"])
        : validUrl(url, ["https:", "http:"]);
    if (!ok) {
      setInvalid(true);
      field.current?.focus();
      return;
    }
    setInvalid(false);
    const saved = await save({
      enabled: editing === "first" ? true : channel.enabled,
      kinds: channel.kinds,
      url,
    });
    if (saved) {
      setEditing(undefined);
      setDraft("");
      (changeButton.current ?? switchButton.current)?.focus();
    }
  };

  const cancel = () => {
    setEditing(undefined);
    setDraft("");
    setInvalid(false);
    (changeButton.current ?? switchButton.current)?.focus();
  };

  const changeUrl = (
    <>
      {" · "}
      <button
        ref={changeButton}
        type="button"
        aria-label={`Change URL for ${words}`}
        onClick={() => {
          setEditing("change");
          setFocusField((n) => n + 1);
        }}
        className="focus-ring h-24 rounded-4 px-4 text-12-5 text-text-muted underline decoration-dotted underline-offset-2 hover:text-text-primary hover:decoration-solid"
      >
        Change URL
      </button>
    </>
  );

  const dot = (danger: boolean) => (
    <span
      aria-hidden="true"
      className={`mr-8 inline-block size-status-dot shrink-0 rounded-circle align-middle ${danger ? "bg-status-danger" : "bg-accent-fg"}`}
    />
  );

  let status: ReactNode;
  if (isEmail && !configured) {
    status = (
      <>
        Not set up. Start koopla-hub with{" "}
        <code className={MONO}>KOOPLA_SMTP_URL</code> and{" "}
        <code className={MONO}>KOOPLA_SMTP_FROM</code> to send email.
      </>
    );
  } else if (failing) {
    status = (
      <span className="text-status-danger">
        {dot(true)}
        Last alert couldn't be delivered: {whyFailed(channel.lastError)}. The
        hub keeps retrying for 24 hours.
      </span>
    );
  } else if (isEmail) {
    const to =
      recipients === undefined
        ? "owners and editors"
        : recipientsWords(recipients);
    const sentFrom = from === null ? "" : `, from ${from}`;
    status = channel.enabled ? (
      recipients === 0 ? (
        <>{dot(false)}On, but no owner or editor has joined yet.</>
      ) : (
        <>
          {dot(false)}To {to}
          {sentFrom}.
        </>
      )
    ) : (
      `Off. Would go to ${to}${sentFrom}.`
    );
  } else if (!channel.configured) {
    // The hint is for an owner who hasn't opened the field: it is the way to
    // it. While the field is open, and for people who can't turn it on,
    // the line is just the state (spec §4.2, §6.2).
    status =
      owner && editing === undefined
        ? `Off. Turn it on to add ${URL_FIELD[name].short}.`
        : "Off.";
  } else if (channel.enabled) {
    status = (
      <>
        {dot(false)}Sending to {shownOrigin(channel)}
        {owner && changeUrl}
      </>
    );
  } else {
    status = (
      <>
        Off. Sends to {shownOrigin(channel)} when on.{owner && changeUrl}
      </>
    );
  }

  const showNothing = nothing && !(isEmail && !configured);
  // Slack takes https only: its error says so, and the webhook alone gets
  // the note about plain http (spec §4.3).
  const warn =
    name === "webhook" && fieldWords !== undefined && plainHttp(draft);

  return (
    <li className="border-t border-border-divider px-20 py-14">
      <div className="flex items-center gap-16">
        <span className="min-w-0 flex-1">
          <span className="block text-14 text-text-primary">{words}</span>
          <span
            className={`mt-3 block text-12-5 ${failing ? "text-status-danger" : "text-text-subtle"}`}
          >
            {status}
            {showNothing && (
              <span className="text-status-warning">
                {" "}
                · sends nothing: tick a kind below
              </span>
            )}
          </span>
          {name === "webhook" && (
            <span className="mt-3 block text-12-5 text-text-subtle">
              Signed like the audit webhook, with the endpoint id{" "}
              <code className={MONO}>koopla:notifications</code>.
            </span>
          )}
        </span>
        {owner && !(isEmail && !configured) && (
          <Switch
            label={SWITCH_LABEL[name]}
            checked={on}
            busy={busy}
            onToggle={toggle}
            buttonRef={switchButton}
          />
        )}
        {!owner && !(isEmail && !configured) && (
          <span className="shrink-0 text-12-5 text-text-secondary">
            {channel.enabled ? "On" : "Off"}
          </span>
        )}
      </div>
      {owner && editing !== undefined && fieldWords !== undefined && (
        <div className="mt-12 flex animate-details flex-col gap-6 motion-reduce:animate-none">
          <label htmlFor={ids.field} className="text-12 text-text-subtle">
            {fieldWords.label}
          </label>
          <input
            ref={field}
            id={ids.field}
            type="url"
            value={draft}
            maxLength={2048}
            autoComplete="off"
            spellCheck={false}
            placeholder={fieldWords.placeholder}
            readOnly={busy}
            aria-invalid={invalid || undefined}
            aria-describedby={
              [
                editing === "change" ? ids.help : undefined,
                invalid ? ids.invalid : undefined,
                warn ? ids.note : undefined,
              ]
                .filter((id) => id !== undefined)
                .join(" ") || undefined
            }
            onChange={(e) => {
              setDraft(e.target.value);
              setInvalid(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              } else if (e.key === "Escape" && !busy) {
                e.preventDefault();
                cancel();
              }
            }}
            className="focus-ring h-endpoint rounded-8 border border-border-field bg-bg-canvas px-10 font-mono text-12 text-text-primary outline-none placeholder:text-text-subtle focus-visible:border-accent-fg"
          />
          {editing === "change" && (
            <p id={ids.help} className="m-0 text-12 text-text-subtle">
              Paste a new URL. The current one stays until you save.
            </p>
          )}
          {invalid && (
            <p id={ids.invalid} className="m-0 text-12 text-status-danger">
              {name === "slack"
                ? "Slack URLs start with https://."
                : "Enter a full address that starts with https:// or http://."}
            </p>
          )}
          {warn && (
            <p id={ids.note} className="m-0 text-12 text-text-muted">
              The hub sends to plain http only on localhost, unless it runs with
              --allow-http-apps.
            </p>
          )}
          <div className="flex gap-8">
            <button
              type="button"
              aria-disabled={busy || undefined}
              onClick={() => void submit()}
              className={
                editing === "first"
                  ? "focus-ring btn-lift mt-4 h-control rounded-8 border border-border-control px-12 text-12 text-text-primary hover:border-border-hover aria-disabled:cursor-progress"
                  : "focus-ring h-24 rounded-4 px-4 text-12 text-text-primary underline decoration-dotted underline-offset-2 hover:decoration-solid aria-disabled:cursor-progress"
              }
            >
              {busy
                ? "Saving…"
                : editing === "first"
                  ? "Start sending"
                  : "Save"}
            </button>
            {editing === "change" && (
              <button
                type="button"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) cancel();
                }}
                className="focus-ring h-24 rounded-4 px-4 text-12 text-text-muted hover:text-text-primary"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
      <div
        role="alert"
        className="mt-8 text-12-5 text-status-danger empty:hidden"
      >
        {error}
      </div>
    </li>
  );
}
