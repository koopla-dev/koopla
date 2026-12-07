import type { App } from "@koopla/spec/types";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { versionText } from "../../ui/version.js";
import { StatusBadge } from "./marks.js";
import { contractStatus, optionName, rowLine } from "./status.js";

/** Rows shown below wide before "Show all" (spec §2). */
const NARROW_ROWS = 5;
/** After an arrow key, the card follows once keys stop (spec §10). */
const FOLLOW_MS = 150;

/**
 * The app list (Contracts.dc.html, spec §2, §10): a listbox, one tab stop,
 * problems first. ↑ ↓ Home End move and select; the card follows 150 ms
 * after the last key.
 */
export function AppList({
  apps,
  selected,
  now,
  onSelect,
}: {
  apps: readonly App[];
  selected: string | undefined;
  now: number;
  onSelect: (app: string) => void;
}) {
  const [moving, setMoving] = useState<string | undefined>(undefined);
  const current = moving ?? selected;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const refs = useRef(new Map<string, HTMLDivElement>());
  const [all, setAll] = useState(false);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  // The URL caught up: the list follows it again.
  if (moving !== undefined && moving === selected) setMoving(undefined);

  const at = apps.findIndex((a) => a.app === current);
  const stop = at === -1 ? apps[0]?.app : current;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: apps.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = apps[Math.max(0, Math.min(apps.length - 1, to))];
    if (!next) return;
    setMoving(next.app);
    refs.current.get(next.app)?.focus();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      onSelect(next.app);
    }, FOLLOW_MS);
  };

  // Below wide: the first 5 and the selected one, then "Show all" (spec §2).
  const shortList = apps.filter((a, i) => i < NARROW_ROWS || a.app === current);
  const hidden = apps.length - shortList.length;

  return (
    <section
      aria-label="Apps"
      className="flex min-h-0 flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface wide:sticky wide:top-22 wide:max-h-contracts-list"
    >
      <p className="m-0 border-b border-border-row px-14 py-12 text-12 text-text-subtle">
        Problems first, then most recently changed
      </p>
      <div
        role="listbox"
        aria-label="Apps"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="min-h-0 wide:overflow-y-auto"
      >
        {apps.map((a) => {
          const isCurrent = a.app === current;
          const inShort = all || shortList.includes(a);
          return (
            <div
              key={a.app}
              ref={(el) => {
                if (el) refs.current.set(a.app, el);
                else refs.current.delete(a.app);
              }}
              role="option"
              aria-selected={isCurrent}
              aria-label={optionName(a, now)}
              tabIndex={a.app === stop ? 0 : -1}
              onClick={() => {
                clearTimeout(timer.current);
                setMoving(undefined);
                onSelect(a.app);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(a.app);
                }
              }}
              className={`focus-inset flex cursor-pointer items-center gap-12 border-b border-l-2 border-b-border-divider px-14 py-11 transition-colors duration-200 ${isCurrent ? "border-l-accent-default bg-bg-hover" : "border-l-transparent hover:bg-bg-hover"} ${inShort ? "" : "hidden wide:flex"}`}
            >
              <StatusBadge status={contractStatus(a)} />
              <span className="min-w-0 flex-1">
                <span
                  title={a.app}
                  className="block truncate text-13-5 text-text-primary"
                >
                  {a.app}
                </span>{" "}
                <span className="mt-2 block truncate text-12 text-text-subtle">
                  {rowLine(a, now)}
                </span>
              </span>{" "}
              <span
                title={versionText(a.current.version)}
                className="max-w-row-version shrink-0 truncate font-mono text-12 text-text-muted"
              >
                {versionText(a.current.version)}
              </span>
            </div>
          );
        })}
      </div>
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => {
            setAll(!all);
          }}
          className="focus-inset w-full px-14 py-11 text-left text-12-5 text-text-muted hover:text-text-primary wide:hidden"
        >
          {all ? "Show fewer" : `Show all ${String(apps.length)} apps`}
        </button>
      )}
    </section>
  );
}
