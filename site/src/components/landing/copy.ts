/**
 * Copy that more than one place uses: the page's meta description is the
 * hero's paragraph (spec §2), and the commands follow what BORG-418's
 * release ships (spec §1; ADR-0027 §7).
 */
export const TITLE =
  "Koopla: your apps describe themselves. You decide what runs.";

export const HERO_TEXT =
  "Koopla is an open-source hub that wires your web and desktop apps together. MCP-style self-description, without AI deciding what runs.";

/** The hero's install command (spec §1, §4.1). */
export const INSTALL = "npm i -D @koopla/cli";

/** The Open source section's command: two lines, three below 760 px (spec §10). */
export const DOCKER = [
  ["docker run", "-p 127.0.0.1:7400:7400"],
  ["ghcr.io/koopla-dev/hub:0.1"],
] as const;
