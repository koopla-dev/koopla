import { useId } from "react";
import { can, useYou } from "../roles/useYou.js";
import { PairingPanel } from "./PairingPanel.js";

/**
 * An empty hub on Overview and Apps (spec §2c, §3): "No apps yet" and its
 * line on the page, with the pairing card below. One card, not a card in a
 * card (BORG-404 design review). A viewer can't pair: the line says who can
 * and there is no card (settings spec §6.2).
 */
export function NoApps() {
  const heading = useId();
  const you = useYou();
  const mayPair = can(you, "editor");
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-16">
      <div>
        <h2 id={heading} className="m-0 text-15 font-semibold">
          No apps yet
        </h2>
        {mayPair ? (
          <p className="m-0 mt-6 text-13 text-text-muted">
            Pair your first app: create a code, then run{" "}
            <code className="font-mono">koopla pair</code> in the app&apos;s
            folder.
          </p>
        ) : (
          you.known && (
            <p className="m-0 mt-6 text-13 text-text-muted">
              An editor or owner can pair one in Settings.
            </p>
          )
        )}
      </div>
      {mayPair && <PairingPanel />}
    </section>
  );
}
