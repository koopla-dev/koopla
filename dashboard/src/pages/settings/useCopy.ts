import { useEffect, useRef, useState, type RefObject } from "react";
import type { Announce } from "../../features/pairing/announce.js";
import { copyShortcut } from "../../features/pairing/format.js";

interface Copy {
  /** The element that shows the text: it is selected when copying fails. */
  text: RefObject<HTMLElement | null>;
  /** ✓ on the copy button for a moment after a copy. */
  copied: boolean;
  /** Why the copy didn't work, with what to do instead. */
  error: string | undefined;
  copy: () => Promise<void>;
}

/**
 * Copies a value to the clipboard. Plain HTTP on a LAN address has no
 * clipboard, so a failure selects the text and says which keys copy it
 * (design/specs/dashboard-settings.md §3.3, as the CI token panel does).
 * `said` is what the live region hears: "Invite link copied".
 */
export function useCopy(
  value: string,
  noun: string,
  said: string,
  announce: Announce,
): Copy {
  const text = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => {
      setCopied(false);
    }, 1500);
    return () => {
      clearTimeout(id);
    };
  }, [copied]);

  const copy = async () => {
    setError(undefined);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      announce(said);
    } catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setError(
        `Copy didn't work. The ${noun} is selected: press ${copyShortcut(navigator.platform)}.`,
      );
    }
  };

  return { text, copied, error, copy };
}
