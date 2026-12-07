import { useEffect, useRef, useState } from "react";
import { Icon } from "../../ui/Icon.js";
import { chipsOf, type ChipStatus } from "./search.js";

const CHIPS: readonly { chip: ChipStatus | "all"; label: string }[] = [
  { chip: "all", label: "All" },
  { chip: "delivered", label: "Delivered" },
  { chip: "retrying", label: "Retrying" },
  { chip: "paused", label: "Paused" },
  { chip: "failed", label: "Failed" },
];

/** The search box's wait after typing stops (spec §4). */
export const SEARCH_DELAY_MS = 250;

/**
 * The list's toolbar (Events.dc.html, spec §4): the search box, then the
 * status chips as toggles.
 */
export function Toolbar({
  q,
  status,
  disabled,
  onSearch,
  onAll,
  onChip,
  inputRef,
}: {
  q: string | undefined;
  status: string | undefined;
  /** The hub has no events: the chips are disabled (spec §6). */
  disabled: boolean;
  onSearch: (q: string | undefined) => void;
  onAll: () => void;
  onChip: (chip: ChipStatus) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [text, setText] = useState(q ?? "");
  // The URL changed by another way, such as Clear filters.
  const [lastQ, setLastQ] = useState(q);
  if (q !== lastQ) {
    setLastQ(q);
    setText(q ?? "");
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const send = (value: string, delay: number) => {
    clearTimeout(timer.current);
    const next = value === "" ? undefined : value;
    if (delay === 0) onSearch(next);
    else
      timer.current = setTimeout(() => {
        onSearch(next);
      }, delay);
  };
  const pressed = chipsOf(status);
  return (
    <div className="flex flex-wrap items-center gap-10 border-b border-border-row p-12">
      <label className="flex h-search min-w-search flex-1 items-center gap-8 rounded-9 border border-border-field bg-bg-canvas px-10 text-text-subtle focus-within:border-accent-fg">
        <Icon name="search" size={14} stroke={2} />
        <span className="sr-only">Filter events</span>
        <input
          ref={inputRef}
          type="search"
          value={text}
          maxLength={100}
          placeholder="Filter by event, app or id"
          onChange={(e) => {
            setText(e.target.value);
            send(e.target.value, SEARCH_DELAY_MS);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && text !== "") {
              e.preventDefault();
              setText("");
              send("", 0);
            }
          }}
          className="min-w-0 flex-1 border-none bg-transparent font-sans text-13 text-text-primary outline-none placeholder:text-text-subtle"
        />
      </label>
      <div role="group" aria-label="Status" className="flex flex-wrap gap-6">
        {CHIPS.map(({ chip, label }) => {
          const on = chip === "all" ? pressed.size === 0 : pressed.has(chip);
          const fill =
            chip === "failed"
              ? "border-transparent bg-status-danger-fill text-text-on-accent"
              : "border-transparent bg-text-primary text-bg-canvas";
          return (
            <button
              key={chip}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => {
                if (chip === "all") onAll();
                else onChip(chip);
              }}
              className={`focus-ring h-24 rounded-pill border px-11 text-12 transition-colors duration-200 disabled:cursor-default disabled:opacity-55 ${on ? fill : "border-border-tag text-text-muted hover:text-text-primary"}`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The filter row (spec §4): "Only events that involve [shop ×] for rule
 * [invoice-to-budget ×]", then Clear filters. Shown when app or rule is
 * set.
 */
export function FilterRow({
  app,
  rule,
  onRemove,
  onClear,
}: {
  app: string | undefined;
  rule: string | undefined;
  onRemove: (which: "app" | "rule") => void;
  onClear: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  if (app === undefined && rule === undefined) return null;
  const remove = (which: "app" | "rule") => {
    onRemove(which);
    // Focus goes to the next chip, or to the search box (spec §4).
    queueMicrotask(() => {
      const next = ref.current?.querySelector<HTMLButtonElement>(
        `[data-filter]:not([data-filter="${which}"])`,
      );
      if (next) next.focus();
      else
        document
          .querySelector<HTMLInputElement>('input[type="search"]')
          ?.focus();
    });
  };
  return (
    <div
      ref={ref}
      className="flex flex-wrap items-center gap-8 border-b border-border-divider px-12 py-8 text-12-5 text-text-muted"
    >
      {app !== undefined && (
        <>
          <span>Only events that involve</span>
          <Chip
            which="app"
            id={app}
            onRemove={() => {
              remove("app");
            }}
          />
        </>
      )}
      {rule !== undefined && (
        <>
          <span>{app === undefined ? "Only events for rule" : "for rule"}</span>
          <Chip
            which="rule"
            id={rule}
            onRemove={() => {
              remove("rule");
            }}
          />
        </>
      )}
      <button
        type="button"
        onClick={onClear}
        className="focus-ring h-24 rounded-4 px-4 text-12-5 text-text-secondary underline decoration-dotted underline-offset-2 hover:decoration-solid"
      >
        Clear filters
      </button>
    </div>
  );
}

function Chip({
  which,
  id,
  onRemove,
}: {
  which: "app" | "rule";
  id: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      data-filter={which}
      aria-label={`Remove filter: ${which} ${id}`}
      title={id}
      onClick={onRemove}
      className="focus-ring inline-flex h-24 max-w-full items-center gap-6 rounded-6 border border-border-tag px-8 font-mono text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
    >
      <span className="truncate">{id}</span>
      <span aria-hidden="true">×</span>
    </button>
  );
}
