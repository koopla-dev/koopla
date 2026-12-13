// The section's button styles (BORG-482 spec §2), shared by the CI token
// panel and the bearer token's line and panel (credential spec §2, §3.1).

/** Create CI token, Cancel, Done, and Set or Replace bearer token. */
export const SECONDARY =
  "focus-ring h-compact rounded-7 border border-border-control bg-bg-surface px-12 text-12 text-text-secondary transition-colors duration-200 hover:bg-bg-hover";

/** Create token and Save token. */
export const PRIMARY =
  "focus-ring h-compact rounded-7 bg-accent-default px-12 text-12 font-semibold text-text-on-accent transition duration-200 hover:brightness-110 aria-disabled:cursor-progress";

/** Revoke's outline, for Remove and Withdraw invite (members spec §3.5). */
export const DANGER =
  "focus-ring h-compact rounded-7 border border-status-danger/55 px-12 text-12 text-status-danger transition duration-200 hover:brightness-110 aria-disabled:cursor-progress";

/** The confirming button of a danger question: Revoke token's fill. */
export const DANGER_FILL =
  "focus-ring h-compact rounded-7 bg-status-danger-fill px-12 text-12 font-semibold text-text-on-accent transition duration-200 hover:brightness-110 aria-disabled:cursor-progress";
