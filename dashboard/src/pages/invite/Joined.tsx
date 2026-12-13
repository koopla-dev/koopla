import type { Member } from "@koopla/spec/types";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { copyShortcut } from "../../features/pairing/format.js";
import { CopyButton } from "../../features/pairing/CopyButton.js";
import { LiveRegion, useAnnouncer } from "../../features/pairing/announce.js";

/** "a viewer", "an editor", "an owner". */
const article = (role: string): string =>
  `${/^[aeiou]/i.test(role) ? "an" : "a"} ${role}`;

/**
 * The joined state (settings spec §5.3): the member token, once. It lives
 * only in this page's state, so closing or reloading the page loses it, as
 * the warning says. Esc does nothing and nothing asks before leaving.
 */
export function Joined({
  member,
  token,
  heading,
}: {
  member: Member;
  token: string;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const warning = useId();
  const text = useRef<HTMLElement>(null);
  const [message, announce] = useAnnouncer();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, 1500);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const copy = async (): Promise<void> => {
    setError(undefined);
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      announce("Token copied");
    } catch {
      // Plain HTTP on a LAN address has no clipboard: select the text.
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setError(
        `Copy didn't work. The token is selected: press ${copyShortcut(navigator.platform)}.`,
      );
    }
  };

  return (
    <>
      <h1
        ref={heading}
        tabIndex={-1}
        className="m-0 flex items-baseline gap-10 text-24 font-semibold tracking--25 break-words outline-none"
      >
        <span aria-hidden="true" className="text-accent-fg">
          ✓
        </span>
        <span className="min-w-0">
          You&apos;re in, <bdi>{member.name}</bdi>
        </span>
      </h1>
      <p className="m-0 mt-12 text-14 text-text-secondary">
        You&apos;re {article(member.role)} on this hub. You&apos;re signed in to
        the dashboard in this browser.
      </p>
      <p className="m-0 mt-24 text-13 text-text-muted">Your token</p>
      <div className="mt-6 flex items-center gap-8 rounded-8 border border-border-row bg-bg-surface py-8 pr-8 pl-12">
        <code
          ref={text}
          className="min-w-0 flex-1 font-mono text-12-5 break-all text-text-primary select-all"
        >
          {token}
        </code>
        <CopyButton
          label="Copy token"
          describedBy={warning}
          copied={copied}
          onCopy={() => void copy()}
        />
      </div>
      <div
        role="alert"
        className="mt-8 text-12 text-status-danger empty:sr-only"
      >
        {error}
      </div>
      <p id={warning} className="m-0 mt-10 text-13 text-text-secondary">
        Copy it now and keep it in your password manager. It&apos;s shown only
        this once. Sign in with it in another browser, or use it with the{" "}
        <code className="font-mono text-12 text-text-secondary">koopla</code>{" "}
        CLI as{" "}
        <code className="font-mono text-12 text-text-secondary">
          KOOPLA_OPERATOR_TOKEN
        </code>
        .
      </p>
      <div className="mt-24 flex justify-end">
        <a
          href="/"
          className="focus-ring btn-lift inline-flex h-field items-center rounded-9 bg-accent-default px-18 text-14 font-semibold text-text-on-accent no-underline"
        >
          Open the dashboard
        </a>
      </div>
      <LiveRegion message={message} />
    </>
  );
}
