import type { Token } from "@koopla/spec/types";
import { useEffect, useRef } from "react";
import { tokenWording } from "./wording.js";

interface ConfirmRowProps {
  token: Token;
  /** The token's app is an MCP server: tokenWording says so. */
  mcp: boolean;
  /** The DELETE is in flight: both buttons are aria-disabled. */
  pending: boolean;
  /** Why the last try failed. Revoke token then tries again. */
  error: string | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * The step before a revoke is sent, directly under the token's row (spec §3).
 * Revoking can't be undone (ADR-0007 §7), so this replaces the canvas's
 * Undo. Focus starts on Cancel, so a double Enter can't revoke; Esc cancels.
 */
export function ConfirmRow({
  token,
  mcp,
  pending,
  error,
  onCancel,
  onConfirm,
}: ConfirmRowProps) {
  const row = useRef<HTMLTableRowElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancel.current?.focus();
  }, []);

  useEffect(() => {
    const el = row.current;
    if (el === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || pending) return;
      e.preventDefault();
      onCancel();
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
    };
  }, [onCancel, pending]);

  const words = tokenWording(token, mcp);
  const button = "focus-ring h-compact rounded-7 px-12 text-12";
  return (
    <tr ref={row} className="grid">
      <td colSpan={5} className="col-span-full bg-bg-danger-subtle px-20 py-12">
        <div className="flex flex-wrap items-center justify-between gap-12">
          <div className="min-w-0">
            <p className="m-0 text-13 text-text-primary">
              Revoke {words.subject}{" "}
              <code className="font-mono">{token.prefix}…</code>?
            </p>
            <p className="m-0 mt-4 text-12-5 text-text-muted">
              {words.consequence}
            </p>
          </div>
          <div className="flex shrink-0 gap-8">
            <button
              ref={cancel}
              type="button"
              onClick={() => {
                if (!pending) onCancel();
              }}
              aria-disabled={pending || undefined}
              className={`${button} border border-border-tag text-text-primary transition-colors duration-200 hover:bg-bg-hover`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (!pending) onConfirm();
              }}
              aria-disabled={pending || undefined}
              className={`${button} bg-status-danger-fill font-semibold text-text-on-accent transition duration-200 hover:brightness-110`}
            >
              {pending ? "Revoking…" : "Revoke token"}
            </button>
          </div>
        </div>
        <div
          role="alert"
          className="mt-8 text-12 text-status-danger empty:sr-only"
        >
          {error}
        </div>
      </td>
    </tr>
  );
}
