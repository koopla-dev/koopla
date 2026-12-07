import { useEffect, useRef, useState } from "react";

/** A text button that copies, as Events' Copy does (Events spec §3). */
export function CopyButton({
  text,
  label,
  announce,
}: {
  text: string;
  label: string;
  /** Says "Copied" to the page's live region. */
  announce: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          announce("Copied");
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            setCopied(false);
          }, 1_400);
        });
      }}
      className={`focus-ring h-24 rounded-4 px-4 font-mono text-12 ${copied ? "text-accent-fg" : "text-text-muted hover:text-text-primary"}`}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
