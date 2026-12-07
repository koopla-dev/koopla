import type { RuleDraft } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { Announce } from "../../features/pairing/announce.js";
import { ago, count } from "../../ui/format.js";
import { Icon } from "../../ui/Icon.js";
import { CopyText } from "../../ui/JsonBox.js";
import { Mark } from "./parts.js";

/** The panel lists this many drafts, then "and N more" (spec §2.1). */
const SHOWN = 8;

const COMMAND = "npx koopla rules apply";

/**
 * "Deploy from git" (spec §2.1): the hub can't reach the repository, so the
 * button opens a non-modal panel that says how rules get to the hub, and
 * which drafts haven't yet.
 */
export function DeployPanel({
  drafts,
  appliedAt,
  commit,
  now,
  announce,
}: {
  /** Newest saved first. Undefined while loading or after an error. */
  drafts: readonly RuleDraft[] | undefined;
  /** The set's last apply, or null when nothing was applied yet. */
  appliedAt: string | null | undefined;
  commit: string;
  now: number;
  announce: Announce;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const n = drafts?.length ?? 0;

  const close = () => {
    setOpen(false);
  };

  // A click outside closes it, and focus stays where the click put it.
  // Escape closes it from anywhere, and focus goes back to the button.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t))
        setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const shown = drafts?.slice(0, SHOWN) ?? [];
  return (
    <div className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        // Starts with the visible "Deploy from git 1" (WCAG 2.5.3).
        aria-label={
          n > 0
            ? `Deploy from git ${count(n)} ${n === 1 ? "draft" : "drafts"} not in git yet`
            : undefined
        }
        onClick={() => {
          setOpen((o) => !o);
        }}
        className="focus-ring btn-lift flex h-field items-center gap-8 rounded-10 border border-border-control bg-bg-surface px-14 text-13 text-text-primary"
      >
        <Icon name="commit" size={15} stroke={2} />
        Deploy from git{" "}
        {n > 0 && (
          <span className="font-mono text-12 text-text-subtle">{count(n)}</span>
        )}
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          className="absolute top-full right-0 z-20 mt-8 w-deploy-panel rounded-12 border border-border-control bg-bg-raised p-16 shadow-popover"
        >
          <h2 className="m-0 text-14 font-semibold text-text-primary">
            Rules run from git
          </h2>
          <p className="m-0 mt-6 text-13 text-text-muted">
            The hub can't read your repository. A change runs once you commit it
            and apply it:
          </p>
          <div className="mt-10 flex items-center justify-between gap-10 rounded-10 border border-border-row bg-bg-canvas px-12 py-10">
            <code className="min-w-0 truncate font-mono text-12-5 text-text-primary">
              {COMMAND}
            </code>
            <CopyText text={COMMAND} label="Copy command" announce={announce} />
          </div>
          <p className="m-0 mt-10 text-12-5 text-text-subtle">
            {appliedAt == null
              ? "Nothing deployed yet."
              : `Last deployed ${ago(now - Date.parse(appliedAt))}${commit === "" ? "" : ` from ${commit}`}.`}
          </p>
          {n > 0 ? (
            <>
              <h3 className="m-0 mt-14 text-13 font-semibold text-text-primary">
                Not in git yet
              </h3>
              <ul className="m-0 mt-6 flex list-none flex-col p-0">
                {shown.map((d) => (
                  <li key={d.rule}>
                    <Link
                      to="/rules"
                      search={{ rule: d.rule, version: "draft", tab: "yaml" }}
                      onClick={() => {
                        close();
                      }}
                      className="focus-ring flex min-w-0 items-center gap-8 rounded-6 px-6 py-6 no-underline hover:bg-bg-hover"
                    >
                      <span
                        title={d.rule}
                        className="min-w-0 truncate font-mono text-13 text-text-primary"
                      >
                        {d.rule}
                      </span>
                      <Mark mark={d.stale ? "stale" : "draft"} />
                      <span className="ml-auto shrink-0 text-12 text-text-subtle">
                        saved {ago(now - Date.parse(d.savedAt))}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {n > SHOWN && (
                <Link
                  to="/rules"
                  search={{ filter: "drafts" }}
                  onClick={() => {
                    close();
                  }}
                  className="focus-ring mt-6 inline-block rounded-4 text-12-5 text-text-muted underline underline-offset-3 hover:text-text-primary"
                >
                  and {count(n - SHOWN)} more
                </Link>
              )}
            </>
          ) : (
            <p className="m-0 mt-14 text-12-5 text-text-subtle">
              No drafts. Edits you save here wait as drafts until they're in
              git.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
