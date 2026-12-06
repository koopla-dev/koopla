import { useCallback, useRef, useState } from "react";
import { PairCard } from "./PairCard.js";
import { TokensCard } from "./TokensCard.js";

/** Says something in the section's one polite live region (spec §5). */
export type Announce = (text: string) => void;

/**
 * Settings › Pairing and tokens (BORG-438 spec §2–§5): the pairing card above
 * the token table. It owns the section's one polite live region; errors use
 * role="alert" on their own lines instead.
 */
export function PairingSection() {
  const [message, setMessage] = useState({ text: "", n: 0 });
  const announce = useCallback<Announce>((text) => {
    setMessage((m) => ({ text, n: m.n + 1 }));
  }, []);
  // Where focus goes when a revoked row was the table's last button.
  const createButton = useRef<HTMLButtonElement>(null);

  return (
    <>
      <div role="status" className="sr-only">
        {/* A new node each time, so the same words are announced again. */}
        <span key={message.n}>{message.text}</span>
      </div>
      <PairCard announce={announce} buttonRef={createButton} />
      <TokensCard announce={announce} fallbackFocus={createButton} />
    </>
  );
}
