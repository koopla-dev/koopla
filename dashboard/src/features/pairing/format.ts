// Text for the pairing card (BORG-438 spec §2, §5).

/** "9:59": whole seconds left, rounded up, so it reads 0:00 only at the end. */
export function countdown(msLeft: number): string {
  const seconds = Math.max(0, Math.ceil(msLeft / 1000));
  const s = seconds % 60;
  return `${String(Math.floor(seconds / 60))}:${s < 10 ? "0" : ""}${String(s)}`;
}

/**
 * When a code expires on this browser's clock: the time it arrived plus its
 * lifetime on the hub's clock. A skewed local clock can't stretch or shrink
 * the 10 minutes (spec §2).
 */
export function localExpiry(
  receivedAt: number,
  code: { createdAt: string; expiresAt: string },
): number {
  return (
    receivedAt +
    (new Date(code.expiresAt).getTime() - new Date(code.createdAt).getTime())
  );
}

/** "K P L - 7 Q 4 - M 2 X", so a screen reader spells the code out. */
export function spelled(code: string): string {
  return Array.from(code).join(" ");
}

/** The copy shortcut: ⌘C on Apple systems, Ctrl+C elsewhere. */
export function copyShortcut(platform: string): string {
  return /Mac|iPhone|iPad/.test(platform) ? "⌘C" : "Ctrl+C";
}
