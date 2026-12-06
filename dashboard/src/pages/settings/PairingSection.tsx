import { useRef } from "react";
import { LiveRegion, useAnnouncer } from "../../features/pairing/announce.js";
import { PairCard } from "../../features/pairing/PairCard.js";
import { TokensCard } from "./TokensCard.js";

/**
 * Settings › Pairing and tokens (BORG-438 spec §2–§5): the pairing card above
 * the token table. It owns the section's one polite live region; errors use
 * role="alert" on their own lines instead.
 */
export function PairingSection() {
  const [message, announce] = useAnnouncer();
  // Where focus goes when a revoked row was the table's last button.
  const createButton = useRef<HTMLButtonElement>(null);

  return (
    <>
      <LiveRegion message={message} />
      <PairCard announce={announce} buttonRef={createButton} />
      <TokensCard announce={announce} fallbackFocus={createButton} />
    </>
  );
}
