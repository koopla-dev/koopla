import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  listMeta,
  STATUS_LOOK,
  STATUS_WORDS,
} from "../../features/rules/wording.js";
import { count, perMinute } from "../../ui/format.js";
import { Icon } from "../../ui/Icon.js";
import type { RuleItem } from "./model.js";
import { Mark } from "./parts.js";
import type { RuleFilter } from "./search.js";

/** The fixed row height, --height-rule-row (spec §3.2). */
export const ROW = 61;
/** The search waits this long after typing stops (spec §3.1). */
export const SEARCH_DELAY_MS = 150;

const CHIPS: readonly { filter: RuleFilter | undefined; label: string }[] = [
  { filter: undefined, label: "All" },
  { filter: "active", label: "Active" },
  { filter: "paused", label: "Paused" },
  { filter: "failing", label: "Failing" },
];

/** The search box and the chips (spec §3.1). */
export function Toolbar({
  q,
  filter,
  drafts,
  onSearch,
  onFilter,
}: {
  q: string | undefined;
  filter: RuleFilter | undefined;
  /** Whether any draft exists: the Drafts chip joins. */
  drafts: boolean;
  onSearch: (q: string | undefined) => void;
  onFilter: (filter: RuleFilter | undefined) => void;
}) {
  const [text, setText] = useState(q ?? "");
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
  const chips = drafts
    ? [...CHIPS, { filter: "drafts" as const, label: "Drafts" }]
    : CHIPS;
  return (
    <div className="flex flex-col gap-10 border-b border-border-row px-12 pt-12 pb-12">
      <label className="flex h-32 items-center gap-8 rounded-9 border border-border-field bg-bg-canvas px-10 text-text-subtle focus-within:border-accent-fg">
        <Icon name="search" size={14} stroke={2} />
        <span className="sr-only">Filter rules</span>
        <input
          type="search"
          value={text}
          maxLength={100}
          placeholder="Filter by rule, app, event or action"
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
        {chips.map((c) => {
          const on = c.filter === filter;
          return (
            <button
              key={c.label}
              type="button"
              aria-pressed={on}
              onClick={() => {
                onFilter(c.filter);
              }}
              className={`focus-ring h-24 rounded-pill border px-10 text-12 transition-colors duration-200 ${on ? "border-transparent bg-text-primary text-bg-canvas" : "border-border-tag text-text-muted hover:text-text-primary"}`}
            >
              {c.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface RuleListProps {
  items: readonly RuleItem[];
  selected: string | undefined;
  /** Selects a row; viaKeys delays the detail by 150 ms (spec §12). */
  onSelect: (id: string, viaKeys: boolean) => void;
  /** What the list shows with no rows (spec §11). */
  empty: ReactNode;
  /** An unsaved new rule's row, above the rest (spec §6.5). */
  unsaved: { id: string } | undefined;
  /**
   * The order is final: the rules and their traffic have loaded, so
   * busiest first won't move the selected row again.
   */
  ordered: boolean;
}

/**
 * The list (Rules.dc.html, spec §3, §12): a virtualised listbox of 61px
 * rows with a roving tabindex.
 */
export function RuleList({
  items,
  selected,
  onSelect,
  empty,
  unsaved,
  ordered,
}: RuleListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string | undefined>(undefined);
  const rows: { key: string; item: RuleItem | undefined }[] = [
    ...(unsaved ? [{ key: "\u0000new", item: undefined }] : []),
    ...items.map((item) => ({ key: item.id, item })),
  ];
  const selectedKey =
    unsaved && selected === undefined ? "\u0000new" : selected;
  const keys = rows.map((r) => r.key);
  const stop =
    (focused !== undefined && keys.includes(focused) && focused) ||
    (selectedKey !== undefined && keys.includes(selectedKey) && selectedKey) ||
    keys[0];
  const stopIndex = stop === undefined ? undefined : keys.indexOf(stop);

  // eslint-disable-next-line react-hooks/incompatible-library -- ADR-0026 §6 virtualises as Events does
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 6,
    getItemKey: (i) => rows[i]?.key ?? i,
    rangeExtractor: useCallback(
      (range: Parameters<typeof defaultRangeExtractor>[0]) => {
        const out = defaultRangeExtractor(range);
        if (
          stopIndex !== undefined &&
          stopIndex >= 0 &&
          !out.includes(stopIndex)
        ) {
          out.push(stopIndex);
          out.sort((a, b) => a - b);
        }
        return out;
      },
      [stopIndex],
    ),
  });

  // The selected row scrolls into view once the order is final, and when
  // the rule changes from outside the list, such as a link; focus stays
  // put. A later reorder from live traffic doesn't scroll the list.
  const shownKey = useRef<string | undefined>(undefined);
  const selectedIndex =
    selectedKey === undefined ? -1 : keys.indexOf(selectedKey);
  useEffect(() => {
    if (!ordered || selectedIndex < 0 || shownKey.current === selectedKey)
      return;
    shownKey.current = selectedKey;
    virtualizer.scrollToIndex(selectedIndex, { align: "auto" });
  }, [ordered, selectedIndex, selectedKey, virtualizer]);

  const wantFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = wantFocus.current;
    if (key === undefined) return;
    const el = [
      ...(scrollRef.current?.querySelectorAll<HTMLElement>("[data-key]") ?? []),
    ].find((e) => e.dataset["key"] === key);
    if (el) {
      wantFocus.current = undefined;
      el.focus({ preventScroll: true });
    }
  });

  const move = (to: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
    if (!row) return;
    wantFocus.current = row.key;
    setFocused(row.key);
    if (row.item) onSelect(row.item.id, true);
    virtualizer.scrollToIndex(keys.indexOf(row.key), { align: "auto" });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = stop === undefined ? -1 : keys.indexOf(stop);
    const page = Math.max(
      1,
      Math.floor((scrollRef.current?.clientHeight ?? ROW) / ROW) - 1,
    );
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: rows.length - 1,
      PageDown: at + page,
      PageUp: at - page,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
      {rows.length === 0 ? (
        empty
      ) : (
        <div
          role="listbox"
          aria-label="Rules"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          className="relative w-full"
          style={{ height: `${String(virtualizer.getTotalSize())}px` }}
        >
          {virtualizer.getVirtualItems().map((v) => {
            const row = rows[v.index];
            if (!row) return null;
            return (
              <Row
                key={row.key}
                rowKey={row.key}
                item={row.item}
                unsavedId={unsaved?.id}
                start={v.start}
                selected={row.key === selectedKey}
                tabStop={row.key === stop}
                onClick={() => {
                  setFocused(row.key);
                  if (row.item) onSelect(row.item.id, false);
                }}
                onFocus={() => {
                  setFocused(row.key);
                }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function Row({
  rowKey,
  item,
  unsavedId,
  start,
  selected,
  tabStop,
  onClick,
  onFocus,
}: {
  rowKey: string;
  item: RuleItem | undefined;
  unsavedId: string | undefined;
  start: number;
  selected: boolean;
  tabStop: boolean;
  onClick: () => void;
  onFocus: () => void;
}) {
  const fresh = item?.active === undefined;
  const status = item?.status;
  const dot =
    fresh || status === undefined ? "mark-hollow" : STATUS_LOOK[status].dot;
  const id = item?.id ?? (unsavedId === "" ? undefined : unsavedId);
  const flow = item ? `${orDots(item.on)} → ${orDots(item.call)}` : "";
  const meta =
    item === undefined || fresh
      ? ""
      : status === undefined
        ? "–"
        : listMeta(status, item.runs);
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={tabStop ? 0 : -1}
      data-key={rowKey}
      onClick={onClick}
      onFocus={onFocus}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      style={{ transform: `translateY(${String(start)}px)` }}
      className={`focus-ring absolute inset-x-0 top-0 flex h-rule-row cursor-pointer items-center gap-12 border-b border-l-2 border-b-border-divider px-14 transition-colors duration-200 outline-none hover:bg-bg-hover ${selected ? "border-l-accent-fg bg-bg-hover" : "border-l-transparent"}`}
    >
      <span
        aria-hidden="true"
        className={`box-border size-dot shrink-0 rounded-circle ${dot}`}
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-6">
          <span
            title={id}
            className={`truncate font-mono text-13 ${id === undefined ? "text-text-subtle" : "text-text-primary"}`}
          >
            {id ?? "new rule"}
          </span>
          {item === undefined ? (
            <Mark mark="new" />
          ) : (
            item.marks.map((m) => <Mark key={m} mark={m} />)
          )}
        </span>
        {flow !== "" && (
          <span
            title={flow}
            className="mt-3 block truncate text-12 text-text-subtle"
          >
            {orDots(item?.on)}
            <span aria-hidden="true"> → </span>
            <span className="sr-only"> to </span>
            {orDots(item?.call)}
          </span>
        )}
      </span>
      {meta !== "" && status !== undefined && item && (
        <span
          aria-hidden="true"
          className={`shrink-0 font-mono text-11-5 whitespace-nowrap ${STATUS_LOOK[status].meta}`}
        >
          {meta}
        </span>
      )}
      {meta === "–" && status === undefined && (
        <span
          aria-hidden="true"
          className="shrink-0 font-mono text-11-5 text-text-subtle"
        >
          –
        </span>
      )}
      <span className="sr-only">{spoken(item)}</span>
    </div>
  );
}

/** An empty on or call, while a new rule has none yet. */
const orDots = (s: string | undefined) =>
  s === undefined || s === "" ? "…" : s;

/** The rest of a row's name (spec §12): ", active, 148 runs a minute". */
function spoken(item: RuleItem | undefined): string {
  if (item === undefined) return ", draft, not deployed";
  if (item.active === undefined) return ", draft, not deployed";
  const parts: string[] = [];
  if (item.status !== undefined) {
    parts.push(STATUS_WORDS[item.status]);
    if (item.status === "active" && item.runs.callsPerMinute !== undefined)
      parts.push(
        item.runs.lastCall === null
          ? "no runs yet"
          : `${perMinute(item.runs.callsPerMinute)} runs a minute`,
      );
  }
  if (item.marks.includes("pinned")) parts.push("pinned");
  if (item.draft !== undefined) parts.push("has a draft");
  return parts.length === 0 ? "" : `, ${parts.join(", ")}`;
}

/** "212 rules · busiest first", or "3 of 212 rules" (spec §3.3). */
export function footerText(shown: number, total: number, filtered: boolean) {
  if (!filtered)
    return `${count(total)} ${total === 1 ? "rule" : "rules"} · busiest first`;
  return `${count(shown)} of ${count(total)} rules`;
}
