import type { EventSummary, RuleSample } from "@koopla/spec/types";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../../api/errors.js";
import { hoursMinutesSeconds } from "../../ui/time.js";
import { Delayed, RetryButton, shortEvent, TEXT_BUTTON } from "./parts.js";
import type { PreviewView } from "./usePreview.js";

/** The three samples of ADR-0010 §5, in the spec's words (§5.2). */
export const SAMPLES: readonly { sample: RuleSample; text: string }[] = [
  { sample: "one", text: "Every field, one item per list" },
  { sample: "two", text: "Every field, two items per list" },
  { sample: "least", text: "Required fields only" },
];

const monthDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

/** "10:02:11", or "Dec 5, 10:02:11" for an earlier day (spec §5.2). */
export function timeOf(ms: number, now: number): string {
  const time = hoursMinutesSeconds(ms);
  return new Date(ms).toDateString() === new Date(now).toDateString()
    ? time
    : `${monthDay.format(ms)}, ${time}`;
}

/**
 * The line above the Mapping table and Test run that says what the values
 * come from, with Change (spec §5.2).
 */
export function EventLine({
  on,
  preview,
  now,
  checking,
}: {
  on: string;
  preview: PreviewView;
  now: number;
  /** A later load has taken over 300 ms: "Checking…" (§5.3). */
  checking: boolean;
}) {
  const { against, choice, fellBack, gone } = preview;
  const answer = preview.preview.data?.against;
  const onApp = on.split(".")[0] ?? "";
  const version = answer?.version;
  const tooLarge =
    preview.preview.error instanceof ApiError &&
    preview.preview.error.code === "sample_too_large";
  const picked = against && "event" in against ? against.event : undefined;
  const event = preview.events.data?.find((e) => e.id === picked);
  const receivedAt = answer?.receivedAt ?? event?.receivedAt;
  const valid = answer?.valid ?? event?.valid;
  const schema =
    version === undefined
      ? `${onApp}'s schema`
      : `${onApp} v${version}'s schema`;

  let line;
  if (tooLarge) {
    line = (
      <span className="text-status-danger">
        {on}'s schema is too large to sample. Pick a recorded event.
      </span>
    );
  } else if (against === undefined) {
    line = <span>Finding the newest {on}…</span>;
  } else if ("sample" in against) {
    const text = SAMPLES.find((s) => s.sample === against.sample)?.text ?? "";
    line =
      choice.kind === "sample" ? (
        <span>
          Values from a sample built from {schema}: {text.toLowerCase()}
        </span>
      ) : (
        <span>
          {fellBack ? `No ${on} in the last 7 days, so values` : "Values"} come
          from a sample built from {schema}
        </span>
      );
  } else {
    const time =
      receivedAt === undefined ? "" : timeOf(Date.parse(receivedAt), now);
    line =
      choice.kind === "event" ? (
        <span>
          Values from <b className="font-medium text-text-secondary">{on}</b>{" "}
          received {time} · {shortEvent(against.event)}
        </span>
      ) : (
        <span>
          Values from the newest{" "}
          <b className="font-medium text-text-secondary">{on}</b>
          {time !== "" && `, received ${time}`}
        </span>
      );
  }

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-8 px-12 pb-12 text-12-5 text-text-subtle">
      <p className="m-0 min-w-0">
        {line}
        {valid === false && (
          <span className="text-status-danger">
            {" "}
            · breaks {onApp}'s contract, so a real one isn't routed
          </span>
        )}
        {gone && <span> · the event you picked is gone</span>} ·{" "}
        <Picker on={on} preview={preview} now={now} onlyEvents={tooLarge} />
      </p>
      {checking && (
        <Delayed>
          <span role="status" className="shrink-0">
            Checking…
          </span>
        </Delayed>
      )}
    </div>
  );
}

type Option =
  | { kind: "event"; key: string; event: EventSummary }
  | { kind: "sample"; key: string; sample: RuleSample; text: string };

/** "Change" and its listbox popover (spec §5.2). */
function Picker({
  on,
  preview,
  now,
  onlyEvents,
}: {
  on: string;
  preview: PreviewView;
  now: number;
  onlyEvents: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const events = preview.events.data ?? [];
  const options: Option[] = [
    ...events.map((e): Option => ({ kind: "event", key: e.id, event: e })),
    ...(onlyEvents
      ? []
      : SAMPLES.map((s): Option => ({ kind: "sample", key: s.sample, ...s }))),
  ];
  const against = preview.against;
  const chosenKey =
    against === undefined
      ? undefined
      : "event" in against
        ? against.event
        : against.sample;
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState({ top: "0px", left: "0px" });
  useEffect(() => {
    if (open) list.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const choose = (o: Option) => {
    preview.setChoice(
      o.kind === "event"
        ? { kind: "event", id: o.event.id }
        : { kind: "sample", sample: o.sample },
    );
    close();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = {
      ArrowDown: Math.min(options.length - 1, active + 1),
      ArrowUp: Math.max(0, active - 1),
      Home: 0,
      End: options.length - 1,
    }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      setActive(to);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const o = options[active];
      if (o) choose(o);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  const optionClass = (i: number) =>
    `flex cursor-pointer items-center gap-8 rounded-6 px-8 py-6 text-12-5 ${i === active ? "bg-bg-hover text-text-primary" : "text-text-secondary"}`;
  return (
    <span className="relative inline-block">
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        onClick={(e) => {
          setActive(
            Math.max(
              0,
              options.findIndex((o) => o.key === chosenKey),
            ),
          );
          setPos(position(e.currentTarget));
          setOpen((o) => !o);
        }}
        className={TEXT_BUTTON}
      >
        Change
      </button>
      {open && (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- closes on a click outside; Escape is its keyboard equivalent
        <div
          className="fixed inset-0 z-30"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          <div
            ref={list}
            id={`${id}-list`}
            role="listbox"
            aria-label={`Values for ${on}`}
            tabIndex={-1}
            aria-activedescendant={
              options[active] ? `${id}-${options[active].key}` : undefined
            }
            onKeyDown={onKeyDown}
            className="absolute z-30 w-event-picker max-w-full rounded-12 border border-border-control bg-bg-raised p-6 shadow-popover outline-none"
            style={pos}
          >
            <div role="group" aria-labelledby={`${id}-recent`}>
              <p
                id={`${id}-recent`}
                className="m-0 px-8 pt-4 pb-4 text-11 text-text-subtle"
              >
                Recent events
              </p>
              {preview.events.isPending && (
                <p className="m-0 px-8 py-6 text-12-5 text-text-muted">
                  Loading events…
                </p>
              )}
              {preview.events.isError && (
                <div className="flex items-center gap-8 px-8 py-6 text-12-5 text-text-muted">
                  Couldn't load recent events.
                  <RetryButton onClick={() => void preview.events.refetch()} />
                </div>
              )}
              {preview.events.isSuccess && events.length === 0 && (
                <p className="m-0 px-8 py-6 text-12-5 text-text-muted">
                  No {on} in the last 7 days.
                </p>
              )}
              {options.map((o, i) =>
                o.kind === "event" ? (
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the listbox takes the keys and points at the option with aria-activedescendant
                  <div
                    key={o.key}
                    id={`${id}-${o.key}`}
                    role="option"
                    aria-selected={o.key === chosenKey}
                    onClick={() => {
                      choose(o);
                    }}
                    className={optionClass(i)}
                  >
                    <span aria-hidden="true" className="w-12 text-accent-fg">
                      {o.key === chosenKey ? "✓" : ""}
                    </span>
                    <span className="font-mono">
                      {timeOf(Date.parse(o.event.receivedAt), now)} ·{" "}
                      {shortEvent(o.event.id)}
                    </span>
                    {!o.event.valid && (
                      <span className="text-status-danger">
                        breaks contract
                      </span>
                    )}
                  </div>
                ) : null,
              )}
            </div>
            {!onlyEvents && (
              <div
                role="group"
                aria-labelledby={`${id}-samples`}
                className="mt-4 border-t border-border-row pt-4"
              >
                <p
                  id={`${id}-samples`}
                  className="m-0 px-8 pt-4 pb-4 text-11 text-text-subtle"
                >
                  A sample from the schema
                </p>
                {options.map((o, i) =>
                  o.kind === "sample" ? (
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the listbox takes the keys and points at the option with aria-activedescendant
                    <div
                      key={o.key}
                      id={`${id}-${o.key}`}
                      role="option"
                      aria-selected={o.key === chosenKey}
                      onClick={() => {
                        choose(o);
                      }}
                      className={optionClass(i)}
                    >
                      <span aria-hidden="true" className="w-12 text-accent-fg">
                        {o.key === chosenKey ? "✓" : ""}
                      </span>
                      {o.text}
                    </div>
                  ) : null,
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </span>
  );
}

/** Under Change, kept on screen. */
function position(el: HTMLElement): { top: string; left: string } {
  const r = el.getBoundingClientRect();
  const top = r.bottom + 6;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - 368));
  return { top: `${String(top)}px`, left: `${String(left)}px` };
}
