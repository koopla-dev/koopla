import { LiveRegion, useAnnouncer } from "./announce.js";
import { PairCard, type PairCardProps } from "./PairCard.js";

/**
 * The pairing card on its own, with its own live region: Overview's and
 * Apps' "Pair an app" (ADR-0012 §6). Settings puts the card in its section
 * instead, which shares one region with the token table.
 */
export function PairingPanel(props: Omit<PairCardProps, "announce">) {
  const [message, announce] = useAnnouncer();
  return (
    <>
      <LiveRegion message={message} />
      <PairCard announce={announce} {...props} />
    </>
  );
}
