import type { App } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { appsQuery } from "../api/queries.js";
import { useHubStatus } from "../live/live.js";
import { useTheme, type ThemeChoice } from "../theme/theme.js";
import { Dot } from "../ui/Dot.js";
import { Icon } from "../ui/Icon.js";
import { Kbd } from "../ui/Kbd.js";
import { isPaletteKey } from "../ui/palette.js";
import type { ShellPage } from "./pages.js";

/** Rows per group while typing, and apps shown with no query (spec §4). */
const MAX_MATCHES = 8;
const MAX_BROWSE = 5;
/** How long after typing stops the result count is announced. */
const ANNOUNCE_MS = 300;
/** The fade-out's length: duration.150, as --animate-palette-out uses. */
const CLOSE_MS = 150;

interface Option {
  kind: "option";
  key: string;
  label: string;
  meta?: string;
  lead: ReactNode;
  /** Theme rows: whether this is the current theme. */
  checked?: boolean;
  /** Runs the row: navigated moves focus to the new page's h1, closed
   * returns it to where it was. */
  run: () => "navigated" | "closed";
}

/** A muted row that can't be chosen: loading, empty and error notes. */
interface Note {
  kind: "note";
  key: string;
  content: ReactNode;
}

type Row = Option | Note;

interface Group {
  key: string;
  label: string;
  rows: Row[];
}

const KIND_TEXT: Record<App["transport"]["kind"], string> = {
  http: "web app",
  websocket: "desktop app",
  mcp: "MCP server",
};

const THEMES: { choice: ThemeChoice; label: string }[] = [
  { choice: "light", label: "Use light theme" },
  { choice: "dark", label: "Use dark theme" },
  { choice: "system", label: "Use system theme" },
];

/** Case-insensitive match in the label, then the meta (spec §4). */
function rank(o: Option, q: string): number {
  if (q === "") return 0;
  if (o.label.toLowerCase().includes(q)) return 1;
  if (o.meta?.toLowerCase().includes(q)) return 2;
  return 0;
}

function filter(options: Option[], q: string): Option[] {
  if (q === "") return options;
  return options
    .map((o) => [o, rank(o, q)] as const)
    .filter(([, r]) => r > 0)
    .sort((a, b) => a[1] - b[1])
    .map(([o]) => o);
}

/** The text with the first match of q in it emphasised. */
function Highlight({ text, q }: { text: string; q: string }) {
  const at = q === "" ? -1 : text.toLowerCase().indexOf(q);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-medium text-text-primary">
        {text.slice(at, at + q.length)}
      </mark>
      {text.slice(at + q.length)}
    </>
  );
}

interface CommandPaletteProps {
  pages: readonly ShellPage[];
  /** Closes the palette; restore is false when it navigated. */
  onClose: (restore: boolean) => void;
}

/**
 * The command palette (spec §4): a modal dialog with a combobox over one
 * listbox of grouped rows. The rest of the app is inert while it is open.
 */
export function CommandPalette({ pages, onClose }: CommandPaletteProps) {
  const navigate = useNavigate();
  const signedOut = useHubStatus().phase === "signedOut";
  const apps = useQuery({ ...appsQuery, enabled: !signedOut });
  const [theme, setTheme] = useTheme();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [announced, setAnnounced] = useState("");
  const listId = useId();
  const optionId = (key: string) => `${listId}-${key}`;
  const q = query.trim().toLowerCase();

  const groups = useMemo((): Group[] => {
    const toPage = (to: ShellPage["to"]) => () => {
      void navigate({ to });
      return "navigated" as const;
    };
    const toApps = (q: string) => () => {
      void navigate({ to: "/apps", search: { q } });
      return "navigated" as const;
    };
    const toApp = (id: string) => () => {
      void navigate({ to: "/apps/$id", params: { id } });
      return "navigated" as const;
    };

    const pageRows: Option[] = [
      ...pages.map((p): Option => ({
        kind: "option",
        key: `page-${p.to}`,
        label: p.label,
        lead: <Icon name={p.icon} size={16} />,
        run: toPage(p.to),
      })),
      // Opens the pairing panel on Apps (BORG-404 spec §4).
      {
        kind: "option",
        key: "pair",
        label: "Pair an app",
        lead: <Icon name="apps" size={16} />,
        run: () => {
          void navigate({ to: "/apps", search: { pair: true } });
          return "navigated" as const;
        },
      },
    ];

    const appRows: Row[] = [];
    if (signedOut) {
      appRows.push({
        kind: "note",
        key: "apps-signed-out",
        content: "Sign in to search apps and rules.",
      });
    } else if (apps.isPending) {
      appRows.push({
        kind: "note",
        key: "apps-loading",
        content: "Loading apps and rules…",
      });
    } else if (apps.isError) {
      appRows.push({
        kind: "note",
        key: "apps-error",
        content: (
          <>
            Couldn&apos;t load apps and rules. Pages still work.{" "}
            <button
              type="button"
              onClick={() => void apps.refetch()}
              className="focus-ring rounded-4 text-accent-fg underline"
            >
              Retry
            </button>
          </>
        ),
      });
    } else if (apps.data.length === 0) {
      // While typing, an empty hub shows no note: the query has no matches.
      if (q === "")
        appRows.push({
          kind: "note",
          key: "apps-empty",
          content: (
            <>
              No apps yet. Connect one with{" "}
              <code className="font-mono">koopla pair</code>.
            </>
          ),
        });
    } else {
      const all: Option[] = [...apps.data]
        .sort((a, b) => a.app.localeCompare(b.app))
        .map((a) => ({
          kind: "option",
          key: `app-${a.app}`,
          label: a.app,
          meta: KIND_TEXT[a.transport.kind],
          lead: (
            <Dot tone={a.presence.status === "online" ? "live" : "offline"} />
          ),
          run: toApp(a.app),
        }));
      const matches = filter(all, q);
      const limit = q === "" ? MAX_BROWSE : MAX_MATCHES;
      appRows.push(...matches.slice(0, limit));
      if (q !== "" && matches.length > limit) {
        appRows.push({
          kind: "option",
          key: "apps-all",
          label: `See all ${String(matches.length)} matching apps`,
          lead: <Icon name="apps" size={16} />,
          run: toApps(query.trim()),
        });
      }
    }

    const themeRows: Option[] = THEMES.map((t) => ({
      kind: "option",
      key: `theme-${t.choice}`,
      label: t.label,
      lead: <Icon name={theme === t.choice ? "check" : "theme"} size={16} />,
      checked: theme === t.choice,
      run: () => {
        setTheme(t.choice);
        return "closed";
      },
    }));

    const out: Group[] = [
      { key: "pages", label: "Pages", rows: filter(pageRows, q) },
      { key: "apps", label: "Apps", rows: appRows },
      { key: "theme", label: "Theme", rows: filter(themeRows, q) },
    ];
    return out.filter((g) => g.rows.length > 0);
  }, [pages, apps, signedOut, q, query, theme, setTheme, navigate]);

  const options = groups.flatMap((g) =>
    g.rows.filter((r): r is Option => r.kind === "option"),
  );
  const current = options[Math.min(active, options.length - 1)];

  // A new query is announced once typing stops.
  useEffect(() => {
    if (q === "") return;
    const id = setTimeout(() => {
      setAnnounced(
        options.length === 0
          ? "No results"
          : `${String(options.length)} results`,
      );
    }, ANNOUNCE_MS);
    return () => {
      clearTimeout(id);
    };
    // Only typing re-announces, not a refetch while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [q]);

  // The active row stays in view.
  useEffect(() => {
    if (current)
      document
        .getElementById(optionId(current.key))
        ?.scrollIntoView({ block: "nearest" });
  });

  const [closing, setClosing] = useState<boolean | undefined>(undefined);
  /** Fades out, then closes. restore returns focus to where it was. */
  const close = (restore: boolean) => {
    if (prefersReducedMotion()) {
      onClose(restore);
      return;
    }
    setClosing(restore);
    closeTimer.current = setTimeout(() => {
      onClose(restore);
    }, CLOSE_MS);
  };
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(closeTimer.current);
    },
    [],
  );
  // ⌘K or Ctrl+K closes, or, during the fade, cancels the close.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isPaletteKey(e)) return;
      e.preventDefault();
      if (closing === undefined) {
        close(true);
        return;
      }
      clearTimeout(closeTimer.current);
      setClosing(undefined);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  });
  const choose = (o: Option) => {
    close(o.run() === "closed");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = options.length;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        e.preventDefault();
        if (n > 0)
          setActive(
            (i) =>
              (Math.min(i, n - 1) + (e.key === "ArrowDown" ? 1 : n - 1)) % n,
          );
        break;
      case "Enter":
        if (e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (current) choose(current);
        break;
      case "Escape":
        e.preventDefault();
        if (query !== "") setQuery("");
        else close(true);
        break;
    }
  };

  // Focus stays in the palette: Tab cycles through its focusable elements,
  // the input and, in the error state, Retry (spec §4).
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    const focusable = [
      ...e.currentTarget.querySelectorAll<HTMLElement>("input, button"),
    ];
    const at = focusable.indexOf(document.activeElement as HTMLElement);
    const next =
      (at + (e.shiftKey ? focusable.length - 1 : 1)) % focusable.length;
    focusable[next]?.focus();
  };

  return createPortal(
    // A click on the backdrop closes, as Esc does from the keyboard.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the backdrop is not a control; Esc is its keyboard equivalent
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-backdrop px-16 pt-palette-top ${closing === undefined ? "" : "animate-palette-out"}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close(true);
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the modal dialog traps Tab, as the APG dialog pattern does */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={trapTab}
        className="flex h-fit w-palette max-w-full animate-palette-in flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface shadow-popover motion-reduce:animate-none"
      >
        <div className="flex h-palette-input items-center gap-10 px-14 text-text-subtle">
          <Icon name="search" size={15} stroke={2} />
          <input
            // The palette opens to type in: moving focus here is its purpose.
            // eslint-disable-next-line jsx-a11y/no-autofocus -- see above
            autoFocus
            role="combobox"
            aria-label="Search apps, rules and pages"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={current ? optionId(current.key) : undefined}
            placeholder="Search apps, rules and pages"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0); // a new query starts from the first row
            }}
            onKeyDown={onKeyDown}
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-15 text-text-primary outline-none placeholder:text-text-subtle"
          />
          <Kbd>esc</Kbd>
        </div>
        <div className="max-h-palette-results overflow-y-auto border-t border-border-row p-6">
          {options.length === 0 && q !== "" ? (
            <div className="flex flex-col gap-4 p-24 text-center">
              <p className="m-0 text-14 text-text-primary">
                {`Nothing matches “${query.trim()}”.`}
              </p>
              <p className="m-0 text-13 text-text-muted">
                Try an app name, a rule id or a page.
              </p>
            </div>
          ) : null}
          <div
            role="listbox"
            id={listId}
            aria-label="Results"
            className={options.length === 0 && q !== "" ? "hidden" : ""}
          >
            {groups.map((g) => (
              <div
                key={g.key}
                role="group"
                aria-labelledby={`${listId}-${g.key}`}
              >
                <div
                  id={`${listId}-${g.key}`}
                  role="presentation"
                  className="px-10 pt-8 pb-4 text-12 text-text-subtle"
                >
                  {g.label}
                </div>
                {g.rows.map((row) =>
                  row.kind === "note" ? (
                    <div
                      key={row.key}
                      role="option"
                      aria-disabled="true"
                      aria-selected="false"
                      className="px-10 py-8 text-13 text-text-subtle"
                    >
                      {row.content}
                    </div>
                  ) : (
                    // The keyboard reaches rows through the combobox's
                    // aria-activedescendant, so a row has only mouse
                    // handlers (APG combobox pattern).
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- see above
                    <div
                      key={row.key}
                      id={optionId(row.key)}
                      role="option"
                      aria-selected={row === current}
                      {...(row.checked !== undefined && {
                        "aria-checked": row.checked,
                      })}
                      title={
                        row.meta ? `${row.label} · ${row.meta}` : row.label
                      }
                      tabIndex={-1}
                      onMouseMove={() => {
                        setActive(options.indexOf(row));
                      }}
                      onClick={() => {
                        choose(row);
                      }}
                      className={`flex cursor-pointer items-center gap-10 rounded-8 px-10 py-8 ${
                        row === current
                          ? "bg-bg-selected text-text-primary"
                          : "text-text-secondary"
                      } ${row.key === "apps-retry" ? "text-accent-fg" : ""}`}
                    >
                      <span className="flex shrink-0 items-center text-text-subtle">
                        {row.lead}
                      </span>
                      <span className="min-w-0 truncate text-14">
                        <Highlight text={row.label} q={q} />
                      </span>
                      {row.meta && (
                        <span className="ml-auto min-w-0 flex-1 truncate text-right font-mono text-12 text-text-subtle">
                          <Highlight text={row.meta} q={q} />
                        </span>
                      )}
                    </div>
                  ),
                )}
              </div>
            ))}
          </div>
        </div>
        <div
          aria-hidden="true"
          className="border-t border-border-row px-14 py-8 font-mono text-12 text-text-subtle"
        >
          ↑↓ move · ↵ open · esc close
        </div>
        <div role="status" className="sr-only">
          {announced}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
