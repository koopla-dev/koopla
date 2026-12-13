import { useEditingClosed } from "../roles/useRoleChange.js";
import { useCan } from "../roles/useYou.js";
import { LiveRegion, useAnnouncer } from "./announce.js";
import { PairCard, type PairCardProps } from "./PairCard.js";

/**
 * The pairing card on its own, with its own live region: Overview's and
 * Apps' "Pair an app" (ADR-0012 §6). Settings puts the card in its section
 * instead, which shares one region with the token table.
 *
 * A viewer can't pair, so the card isn't rendered for them; the region stays,
 * to say so when a role changes while the card is open (settings spec §6.5).
 */
export function PairingPanel(props: Omit<PairCardProps, "announce">) {
  const [message, announce] = useAnnouncer();
  useEditingClosed(announce);
  const mayPair = useCan()("editor");
  return (
    <>
      <LiveRegion message={message} />
      {mayPair && <PairCard announce={announce} {...props} />}
    </>
  );
}
