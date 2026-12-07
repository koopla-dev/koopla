/**
 * The terminal's session and the `koopla test` tab, in the CLI's own words
 * in a 60-column terminal (spec §7.1, §7.5). Abridged as the board is:
 * every line shown is the CLI's line, character for character, but
 * prompts, headers, spinners and the Next and fix blocks are left out.
 *
 * Run for real on 2026-12-07 against a hub started with --name hub.local,
 * the invoicer and the shop (BORG-415). The real output won over the
 * spec's draft: init's details, pair's "· 0 events", apply's "<0.1s" on a
 * local hub and the passing run's 0.6s.
 *
 * The roles follow OUTPUT.md §2: the subject bold, details dim, ✓ green,
 * ✕ and `breaking` red.
 */
import { parseTranscript } from "./transcript.ts";

/** The invoicer's folder, the terminal's title. */
export const SESSION_TITLE = "~/invoicer";

export const SESSION = parseTranscript([
  "$ npx koopla init",
  "{green ✓} wrote {bold koopla.json}       {dim 1 action · 0 events · 1 schema}",
  "{green ✓} wrote {bold AGENTS.md}         {dim tells your coding tool to keep the}",
  "                          {dim manifest current}",
  "",
  "$ npx koopla pair --hub http://localhost:7400",
  "{green ✓} Published {bold invoicer@1.2.0}  {dim 1 action · 0 events}",
  "  {green ✓} {bold invoicer} is paired with {bold hub.local}",
  "",
  "$ npx koopla rules apply rules",
  "{green ✓} Every mapping matches {dim · 2 apps checked}",
  "{green ✓} Applied in {bold <0.1s} {dim · no events dropped}",
  "  {green ✓} invoice-on-order    {dim live}",
  "",
  '$ git commit -qam "Bill in EUR only, drop currency"',
  "$ npx koopla test",
  "",
  "  {bold invoicer@1.3.0} {dim against hub.local · 1 rule uses this app}",
  "",
  "{green ✓} Compared with {bold v1.2.0}, live on hub.local",
  "{green ✓} Compared with the code  {dim koopla.json is up to date}",
  "",
  "  {red ✕} create_invoice    input.currency  {dim removed}    {red breaking}",
  "  {green ✓} create_invoice    output          {dim matches}",
  "",
  "  {bold Rules this would break}",
  "  {red ✕} invoice-on-order   {dim maps $.currency} →",
  "                       {dim create_invoice.currency}",
  "",
  "{red ✕} {red 1 breaking change} {dim · 1 passed · 0.6s}",
  "{dim exit code 1 · koopla.dev/docs/contracts}",
]);

/** The `koopla test` tab: the no-change run at invoicer 1.2.0. */
export const TEST_PASS = parseTranscript([
  "$ npx koopla test",
  "",
  "  {bold invoicer@1.2.0} {dim against hub.local · 1 rule uses this app}",
  "",
  "{green ✓} Compared with {bold v1.2.0}, live on hub.local",
  "{green ✓} Compared with the code  {dim koopla.json is up to date}",
  "",
  "  {green ✓} create_invoice    input   {dim matches}",
  "  {green ✓} create_invoice    output  {dim matches}",
  "",
  "{green ✓} {green No changes} {dim · 2 passed · 0.6s}",
  "{dim exit code 0 · koopla.dev/docs/contracts}",
]);
