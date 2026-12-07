import type { RuleState } from "@koopla/spec/types";
import type { ReactNode } from "react";
import type { RuleStatus } from "../../features/rules/status.js";
import { contractPause } from "../../features/rules/wording.js";
import { retryOf, splitAddress, type Definition } from "./model.js";
import { Mark } from "./parts.js";

/** A card's second line and its look, by the rule's state (spec §4.4). */
interface Note {
  text: string;
  danger: boolean;
}

export interface StripProps {
  def: Definition;
  status: RuleStatus | undefined;
  state: RuleState | undefined;
  /** The last call's failure in words, for a failing rule. */
  failure: string | undefined;
  /** Whether the call app is offline, for a retrying rule. */
  callOffline: boolean;
  /** The apps the hub has, by id: a missing one says so. */
  apps: ReadonlySet<string> | undefined;
  /** A draft is shown: the wires are still. */
  draft: boolean;
  /** What a draft changes, by card. */
  changed: { on: boolean; call: boolean; retry: boolean };
  /** In edit mode, the cards' fields. */
  edit?: { when: ReactNode; then: ReactNode; attempts: ReactNode };
}

/** The WHEN / MAP / THEN strip (Rules.dc.html, spec §4.4). */
export function Strip({
  def,
  status,
  state,
  failure,
  callOffline,
  apps,
  draft,
  changed,
  edit,
}: StripProps) {
  const on = typeof def["on"] === "string" ? def["on"] : "";
  const call = typeof def["call"] === "string" ? def["call"] : "";
  const [onApp] = splitAddress(on);
  const [callApp] = splitAddress(call);
  const fields = Object.keys(
    (def["map"] as Record<string, unknown> | undefined) ?? {},
  ).length;
  const { attempts, backoff } = retryOf(def);

  const pause = contractPause(state);
  const pinOf = (app: string) => state?.pins.find((p) => p.app === app);
  let when: Note = { text: `from ${onApp}`, danger: false };
  let then: Note = { text: `on ${callApp}`, danger: false };
  if (apps !== undefined && on !== "" && !apps.has(onApp))
    when = { text: `no app ${onApp}`, danger: true };
  if (apps !== undefined && call !== "" && !apps.has(callApp))
    then = { text: `no app ${callApp}`, danger: true };
  if (pause?.app !== undefined && pause.broken !== undefined) {
    const note = {
      text: `${pause.app} v${pause.broken} breaks it`,
      danger: true,
    };
    if (pause.app === callApp) then = note;
    else if (pause.app === onApp) when = note;
  } else if (status === "failing" && failure !== undefined) {
    then = { text: `last call: ${failure}`, danger: true };
  } else if (status === "retrying") {
    then = {
      text: callOffline
        ? `${callApp} is offline · retrying`
        : "retrying the last call",
      danger: false,
    };
  }
  const onPin = pinOf(onApp);
  const callPin = pinOf(callApp);
  if (status !== "paused" && callPin && !then.danger)
    then = {
      text: `on ${callApp} · pinned to v${callPin.version}`,
      danger: false,
    };
  if (status !== "paused" && onPin && !when.danger)
    when = {
      text: `from ${onApp} · pinned to v${onPin.version}`,
      danger: false,
    };

  const live = !draft && (status === "active" || status === "retrying");
  const wire =
    draft || status === "paused"
      ? "text-border-hover"
      : status === "failing"
        ? "text-status-danger"
        : "text-accent-fg";
  const wireEl = (
    <div
      aria-hidden="true"
      className={`wire-dash mx-6 hidden wide:block ${wire} ${live ? "animate-march motion-reduce:animate-none" : ""}`}
    />
  );
  const label = "m-0 font-mono text-11 tracking-50 text-text-subtle";
  const mapLine =
    attempts === 1
      ? "no retries"
      : `retry ${String(attempts ?? 5)}×, ${backoff === undefined || backoff === "exponential" ? "backoff" : backoff}`;
  const fieldsText =
    fields === 0
      ? "no fields"
      : `${String(fields)} ${fields === 1 ? "field" : "fields"}`;

  return (
    <div className="grid grid-cols-1 items-center gap-10 p-20 wide:grid-cols-strip wide:gap-0">
      <Card
        dashed
        danger={when.danger}
        changed={changed.on}
        title="WHEN"
        labelClass={label}
      >
        {edit ? (
          edit.when
        ) : (
          <p title={on} className="m-0 mt-6 truncate font-mono text-13-5">
            {on}
          </p>
        )}
        <p
          className={`m-0 mt-4 text-12 ${when.danger ? "text-status-danger" : "text-text-muted"}`}
        >
          {edit && on === "" ? " " : when.text}
        </p>
      </Card>
      {wireEl}
      <Card centre changed={changed.retry} title="MAP" labelClass={label}>
        <p className="m-0 mt-6 text-13-5">{fieldsText}</p>
        {edit ? (
          edit.attempts
        ) : (
          <p className="m-0 mt-4 text-12 text-text-muted">{mapLine}</p>
        )}
      </Card>
      {wireEl}
      <Card
        danger={then.danger}
        changed={changed.call}
        title="THEN"
        labelClass={label}
      >
        {edit ? (
          edit.then
        ) : (
          <p title={call} className="m-0 mt-6 truncate font-mono text-13-5">
            {call}
          </p>
        )}
        <p
          className={`m-0 mt-4 text-12 ${then.danger ? "text-status-danger" : "text-text-muted"}`}
        >
          {edit && call === "" ? " " : then.text}
        </p>
      </Card>
    </div>
  );
}

function Card({
  title,
  dashed = false,
  centre = false,
  danger = false,
  changed,
  labelClass,
  children,
}: {
  title: string;
  dashed?: boolean;
  centre?: boolean;
  danger?: boolean;
  changed: boolean;
  labelClass: string;
  children: ReactNode;
}) {
  const border = danger ? "border-status-danger/88" : "border-border-tag";
  return (
    <div
      className={`relative min-w-0 animate-rise rounded-12 border p-14 motion-reduce:animate-none ${dashed ? "border-dashed" : "bg-bg-raised"} ${centre ? "text-center" : ""} ${border}`}
    >
      <p className={labelClass}>{title}</p>
      {changed && (
        <span className="absolute top-10 right-10">
          <Mark mark="draft" text="changed" />
        </span>
      )}
      {children}
    </div>
  );
}
