# Dashboard: an MCP server's bearer token on Settings › Pairing and tokens (BORG-486)

No artboard draws this. It extends the Settings board (`source/Settings.dc.html`, `artboards/dashboard/settings.png`), the BORG-438 build of its token table (`dashboard/src/pages/settings/`) and the Create CI token panel ([`dashboard-settings-ci-token.md`](dashboard-settings-ci-token.md), BORG-482), whose shape the new panel copies. This spec covers the credential line under an MCP server's token, the Set and Replace panel, what Revoke says for an MCP token, every state, keyboard use and WCAG 2.1 AA. "Known issues in the canvas" in [`../README.md`](../README.md) lists it for the board.

**Contract:** [ADR-0030](../../docs/adr/0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md) §4, §5, §7 and §9.

- `GET /api/v1/tokens`: each `Token` has `serverCredential`, `null` or `{ kind: "bearer", origin, setAt, state }`, where `state` is `ok`, `unreadable` or `other_origin`.
- `PUT /api/v1/tokens/{id}/server-credential` (operator) with `{ "bearer": "<token>" }` answers `200` with `McpSync`. It fails with `404 token_not_found`, `409 not_serving_token`, `422 server_credential_invalid`, or `502 mcp_unreachable` with a `reason`. A failure stores nothing.
- `DELETE /api/v1/tokens/{id}` deletes the token's credential in the same step.

**Reused, unchanged:** the "App tokens" card and its rows, the confirmation row, the section's one polite live region (`announce`), `focus-ring`, the 200 ms loading delay (`useDelayed`), the `info` icon, the sign-in field's Show button, and every colour token named below. **No new design tokens.** The one new size, the field's width, goes in `dashboard/src/styles/theme.css` and names this spec.

Sample data is made up: the server `mailer` at `https://mailer.acme.internal/mcp`.

---

## 1. Where it lives

An MCP server's token keeps its row. A **credential line** sits under it, inside the same item, and the panel (§3) opens under that line:

```text
┌ App tokens ─────────────────────────────── 6 active  [ Create CI token ] ┐
├──────────────────────────────────────────────────────────────────────────┤
│ APP            SCOPES              CREATED   LAST USED                   │
│ budget         actions:serve …     Oct 3     1 min ago        [Revoke]   │
│ kpl_live_7b02…                                                           │
├──────────────────────────────────────────────────────────────────────────┤
│ mailer (MCP)   actions:serve       Dec 7     2 min ago        [Revoke]   │
│ kpl_live_c1a8…                                                           │
│ Bearer token · set Dec 12                     [ Replace bearer token ]   │
├──────────────────────────────────────────────────────────────────────────┤
│ the panel (§3), only while it is open                                    │
├──────────────────────────────────────────────────────────────────────────┤
│ shop           actions:serve …     Nov 12    just now         [Revoke]   │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Why a line under the row, not a button beside Revoke.** ADR-0030 §9 first put the button beside Revoke, but the action column is 90px wide and every row shares the grid, so "Replace bearer token" can't fit there without squeezing every other row. The line under the row has room for the state and its button, and the button still sits at the row's right edge, under Revoke. The ADR now says so. The state is something to read, so it gets words, not only a button.
- **It's its own `tr`,** as the confirmation row is: one `td` with `colSpan={5}` and `col-span-full`, no top border, padding `0 20 11`. The token row above it drops its bottom padding from `11` to `6`, so the two read as one item between the dividers.
- **Inside:** a flex row, `items-center justify-between`, gap `12`, `flex-wrap`. The state (§2) on the left, the button on the right.
- **Which rows get one:**

  | Token                                                                                      | Credential line                        |
  | ------------------------------------------------------------------------------------------ | -------------------------------------- |
  | the **serving token** of an app whose transport is `mcp` with a `url`                      | the state (§2) and Set or Replace      |
  | any other token with a `serverCredential` (an older hub's second token, before re-pairing) | the state only, with no button         |
  | revoked on this visit, and it had a `serverCredential`                                     | "Bearer token deleted" (§2), no button |
  | an app token of an app that isn't MCP, a stdio MCP server's, a CI token                    | none                                   |

  The serving token is the app's newest active app token with `actions:serve`: the hub's `ServingToken` rule (ADR-0030 §4). One function in `tokens.ts` picks it, so the table and the hub agree. Since re-pairing revokes an MCP server's older tokens (§5 of the ADR), it is usually the app's only token.

- **While the apps are loading or failed,** the page can't tell which apps are MCP servers. A token with a `serverCredential` shows its state with no button. Every other token shows no line. Once the apps load, the lines and buttons appear. Nothing else waits for the apps.
- **Below 640px** the table scrolls sideways inside its region (BORG-438). The credential line's cell and the panel's cell are `sticky left-0` and as wide as the card (the `tokens-span` utility: `100cqw` against `tokens-host`), so the button and the form stay in view and never scroll off with the table.

## 2. The credential line: four states

Text is 12px. The state is a `<p>`; hosts are `font-mono` 11.5px inside `<bdi>`, as app ids are elsewhere.

| `serverCredential`             | Line                                                                                              | Style                                                                                                                      | Button                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `null`                         | "No bearer token"                                                                                 | `text.subtle`                                                                                                              | "Set bearer token"     |
| `state: "ok"`                  | "Bearer token · set Dec 12"                                                                       | `text.muted`. The date is a `<time>` with `shortDate`, and `fullDateTime` in its `title`, as Created is                    | "Replace bearer token" |
| `state: "unreadable"`          | "Bearer token unreadable · sealed with another key file"                                          | the `info` icon (13px, stroke 1.7, `aria-hidden`) and "Bearer token unreadable" in `status.warning`; the rest `text.muted` | "Replace bearer token" |
| `state: "other_origin"`        | "Bearer token for `old.acme.internal` · mailer moved to `mailer.acme.internal`, so it isn't sent" | as unreadable: icon and "Bearer token for `old.acme.internal`" in `status.warning`; the rest `text.muted`                  | "Replace bearer token" |
| revoked on this visit, had one | "Bearer token deleted"                                                                            | `text.subtle`                                                                                                              | none                   |

- **"No bearer token" isn't a warning.** Most MCP servers need none (ADR-0030 §8), so the quiet tone is right. If the server does need one, it shows as offline on Overview and Apps, as now (ADR-0030 §9).
- **The two problem states are warnings, not errors.** The hub keeps the credential and sends nothing (ADR-0030 §3, §4). Nothing was lost that the operator can't fix here, and for `unreadable` a restart with the right key file brings it back. Colour never carries the state alone: the words do, and the icon is decoration.
- **Hosts** are shown as the CLI shows them (`cli-pair.md` §2.1): the origin without its scheme when it is `https://`, the full origin otherwise (`http://127.0.0.1:4101`). The old host comes from `serverCredential.origin`. The new one comes from the app's `transport.url` in the apps query. When the apps haven't loaded, `other_origin` reads "Bearer token for `old.acme.internal` · the server moved, so it isn't sent".
- **Long hosts** wrap at the line's width (`break-all` inside `<bdi>`), and the button wraps under the text, aligned right. Nothing is cut.
- **The button:** the secondary style of Create CI token: `h-compact` (28px), padding `0 12`, radius `7`, 1px `border.control`, `bg.surface`, 12px `text.secondary`, `hover:bg.hover`. Its accessible name adds the app: "Set bearer token for mailer", "Replace bearer token for mailer", so it starts with its visible text (2.5.3). `aria-expanded={false}` and `aria-controls` the row's panel id (`credential-panel-<token id>`).

## 3. The panel

The button opens a panel under the credential line. Like the CI panel it isn't a dialog. It is a `section` with `aria-labelledby` its heading, padding `16 20`, `bg.canvas`, a 1px `border.row` top and bottom edge, and the `rise` motion (`.25s`, none under `prefers-reduced-motion`). In the table it is one more `tr` with one `td colSpan={5}`.

- **While it is open, its row's button is gone,** as Create CI token's is. Cancel closes it and brings the button back.
- **One credential panel at a time.** Opening another row's closes the first and drops its value. The CI panel is separate and can be open too.
- **Revoke on the same row** closes the panel, drops its value, and opens the confirmation row (§5) under the credential line.

### 3.1 Entering the token

```text
  Bearer token for mailer
  The hub sends it to mailer.acme.internal with every request, and keeps it
  sealed: nobody can read it back, here or through the API.

  Bearer token
  [ ••••••••••••••••••••••••••••••   ] [ Show ]       [ Cancel ]  [ Save token ]
  Paste the token alone, without "Bearer ". Give the hub one that can do
  only what your rules need.
```

| Part           | Spec                                                                                                                                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Heading**    | `h3` "Bearer token for **mailer**", 14px weight 600 `text.primary`, the app id in `font-mono` inside `<bdi>`. `tabIndex={-1}`, `outline-none`                                                                                                                                                                 |
| **Line**       | 13px `text.muted`, `mt-4`. Set: "The hub sends it to **mailer.acme.internal** with every request, and keeps it sealed: nobody can read it back, here or through the API." Replace adds: "The current token stays until this one works." The host is the app's current one, as §2 writes it, in `text.primary` |
| **State note** | only for `unreadable` and `other_origin`, `mt-10`: the `info` icon in `status.warning` and 13px `text.primary`, copy below                                                                                                                                                                                    |
| **Label**      | a visible `<label for>` "Bearer token", 12px `text.muted`, `mt-14`, `mb-6`. Linked by `for`/`id`, so Show's text doesn't join the input's name (as sign-in)                                                                                                                                                   |
| **Input**      | `type="password"`, `h-32`, radius `8`, 1px `border.field`, `bg.canvas`, padding `0 10`, `font-mono` 12.5px `text.primary`, placeholder "Paste the token" in `text.subtle`. `flex-1`, `min-w-0`; at `wide` and above it is `--width-bearer-field: 360px` wide (`wide:w-bearer-field`)                          |
| **Show**       | the sign-in Show button at the row's height: `h-32`, padding `0 12`, radius `8`, 1px `border.control`, no fill, 12px `text.secondary`, `hover:bg.hover`. "Show", or "Hide" while the token shows                                                                                                              |
| **Cancel**     | secondary, as the row's button                                                                                                                                                                                                                                                                                |
| **Save token** | primary, as Create token: `h-compact`, padding `0 12`, radius `7`, `accent.default`, 12px weight 600 `text.on-accent`, `hover:brightness-110`                                                                                                                                                                 |
| **Help**       | 12px `text.subtle`, `mt-6`: "Paste the token alone, without "Bearer ". Give the hub one that can do only what your rules need."                                                                                                                                                                               |
| **Error line** | `role="alert"`, 12px `status.danger`, `mt-8`, `empty:sr-only`, as the CI panel's. Above the help line                                                                                                                                                                                                         |

- **Layout:** input and Show, then Cancel and Save token, on one row with gap `8` and `flex-wrap`; the buttons push right (`ml-auto`). Below `wide` (780px) the input and Show take the whole row and the buttons wrap under it, aligned right.
- **The fields are a `<form>`,** so Enter in the input saves. Save token is never `disabled`, so it always explains itself.
- **Input attributes:** `autoComplete="off"`, `spellCheck={false}`, `autoCapitalize="off"`, `autoCorrect="off"`, `name="bearer"`. The token belongs to another system, so the hub's origin is the wrong place for a browser to save it. A password manager may still offer to, and that is the operator's choice.
- **Show** switches the input to `type="text"` and back. Focus stays on the button. Its accessible name is "Show bearer token" or "Hide bearer token". Every time the panel closes, it goes back to hidden.
- **Esc** anywhere in the panel works like Cancel, unless a save is in flight.

**State notes:**

- **`unreadable`:** "The hub can't open the stored token: it was sealed with another key file. If the hub started with the wrong `--sealing-key-file`, restart it with the right one and the token comes back. If the key file is lost, paste the token again here." The flag is `font-mono` 12px `text.secondary`.
- **`other_origin`:** "The stored token was given for **old.acme.internal**, and mailer is now at **mailer.acme.internal**, so the hub doesn't send it there. Paste a token for the new address." Hosts as §2.

### 3.2 Checking before anything is sent

Save token trims spaces and line breaks around the value, then checks it against `BearerToken` (ADR-0030 §7). A failed check sends nothing, shows its message in the error line, sets `aria-invalid` on the input, links the line with `aria-describedby` (before the help line), and keeps focus in the input. Typing clears it.

| Value                                     | Message                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| empty                                     | "Paste the bearer token first."                                                |
| starts with `Bearer ` (any case)          | "Paste the token alone, without "Bearer " in front."                           |
| a space or a character outside `!` to `~` | "That isn't a bearer token: it has spaces or characters a header can't carry." |
| over 4,096 characters                     | "That's longer than a bearer token can be (4,096 characters)."                 |

The messages never repeat the value.

### 3.3 Saving

- Save token reads "Saving…" and gets `aria-disabled="true"` and `cursor-progress`. Cancel gets `aria-disabled` too, and the handlers of both do nothing until the answer comes. The input becomes `readOnly` (not disabled, so focus stays). The section gets `aria-busy="true"`. Esc does nothing. Show still works.
- **The hub checks the token with the server before it stores it** and waits up to 10 seconds (ADR-0030 §7). After the 200 ms loading delay, a line appears under the row, 12px `text.muted`: "Checking it with **mailer.acme.internal**…", and the live region says the same once. No spinner, as elsewhere on the page.

### 3.4 Saved

**When the sync paused no rules,** the panel closes and the line becomes "Bearer token · set Dec 12". The `PUT` answers with the sync, not the token, so the tokens query is refetched first, and the panel closes once it has the new `serverCredential` (Save token reads "Saving…" until then). The line never shows the old state, and Last used moves too. The apps query is invalidated too, since the sync may have published a version. Focus goes to the row's button, which now reads "Replace bearer token". The live region says what the hub listed:

| `McpSync`              | Announcement                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `outcome: "unchanged"` | "Bearer token for mailer saved. The server listed its 2 tools, with no change."        |
| `outcome: "published"` | "Bearer token for mailer saved. The server listed 3 tools, published as mailer@1.0.1." |

Counts pluralise: "1 tool". Calls the hub held while the server refused it go out on their own (ADR-0030 §6). The page doesn't track them, so it doesn't promise them.

**When the sync paused rules** (`rules.paused` isn't empty), the panel stays open, because a sighted operator would miss an announcement:

```text
  ✓ Bearer token for mailer saved
  The server listed 2 tools, published as mailer@2.0.0. That version paused
  1 rule that calls mailer, and its events are held until it's fixed.

  · receipt-on-order

                                                                    [ Done ]
```

- **Heading** `h3`, as §3.1's, with a ✓ in `accent.fg` before it, `aria-hidden`. Focus goes to it.
- **Line** 13px `text.secondary`. "That version paused 1 rule that calls mailer, and its events are held until it's fixed." Several: "That version paused 2 rules that call mailer, and their events are held until they're fixed."
- **Rules** a `ul`, `mt-10`, 12.5px. Each rule's name is `font-mono`, a link to `/rules/$id` in `accent.fg` with an underline, as Contracts links rules. No new tab: nothing on this panel is lost by leaving.
- **Done** secondary, aligned right, `mt-14`. It closes the panel and focuses the row's button. Esc does the same here: there's no secret left to lose.

The row's line has already changed under the panel.

### 3.5 Failed

The panel stays open with the value kept, so trying again is one click, and focus goes to the input with its value selected, so a paste replaces it. The error line says why. Every message ends with what happened to the stored token: Set ends with "Nothing was stored." and Replace with "Nothing was stored, and the current token stays."

| Cause                                                                      | Message                                                                                                                                                                                                 |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `502 mcp_unreachable`, `reason` `authorization_refused` or `authorization` | "**mailer.acme.internal** refused this token. Check it with whoever runs the server." + ending                                                                                                          |
| `502 mcp_unreachable`, any other reason                                    | "The hub couldn't reach **mailer.acme.internal**: {detail}" + ending. `{detail}` is the problem's, with its final full stop removed and one added back                                                  |
| `422 server_credential_invalid`                                            | "The hub didn't accept this token: {detail}" + ending                                                                                                                                                   |
| `409 not_serving_token`                                                    | "This token no longer calls mailer: the server was paired again or changed." + ending. The tokens and apps queries are invalidated, so the table shows the token that does                              |
| `404 token_not_found`                                                      | The panel closes and its value is dropped. The tokens query is invalidated, focus moves as after a revoke (BORG-438), and the live region says "That token is no longer active, so nothing was stored." |
| `NetworkError`                                                             | "Couldn't reach the hub. Try again." The tokens query is invalidated as well, because an answer that was lost may have stored it                                                                        |
| `401`                                                                      | the shell's signed-out handling, as every other request                                                                                                                                                 |
| any other `ApiError` or a broken answer                                    | "Couldn't save the token: {message}." with the message's own final full stop removed first, as the revoke error does                                                                                    |

The `reason`, not the `detail`, picks the row (ADR-0030 §6). Hub text is shown as text, never as HTML.

### 3.6 The secret stays in the field

As the CI token's secret is handled (BORG-482 §2.3), and ADR-0030 §9:

- **It lives only in the input's React state.** It never goes into the query cache, the mutation cache, a URL, `localStorage`, `sessionStorage` or a log. The mutation's variables carry the token id only; `mutationFn` reads the value from a ref when it sends the `PUT`, so TanStack never holds it.
- **It is dropped** on Cancel, Esc, a successful save, closing the panel for any reason (Revoke on the row, opening another row's panel), leaving the page and unmounting. After a failed save it stays in the field, so it can be sent again or corrected.
- **The answer** is an `McpSync`, which carries no secret.

## 4. Keyboard and focus

| Moment                                         | Focus goes to                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| Set or Replace bearer token is pressed         | the input                                                                             |
| Save token with a value that fails §3.2        | stays in the input                                                                    |
| a save fails (§3.5)                            | the input, with its value selected. The alert line is announced                       |
| saved, nothing paused                          | the row's "Replace bearer token" button                                               |
| saved, rules paused                            | the panel's "Bearer token for mailer saved" heading                                   |
| Cancel, Esc or Done                            | the row's Set or Replace button, back on the credential line                          |
| Revoke on the same row while the panel is open | the confirmation row's Cancel, as BORG-438 sets                                       |
| `404` while saving                             | as after a revoke: the next row's Revoke, else the previous, else Create pairing code |

- **Tab order** follows the DOM: the token row (its scopes toggle and Revoke), the credential line's button, then the panel (input, Show, Cancel, Save token; or the rule links and Done), then the next row.
- **Nothing is trapped.** The panel isn't modal, so Tab can leave it, and a value left in an open panel stays until it closes.
- The panel is a `section` with `aria-labelledby` its heading, so screen reader users can find it as a region. Its id is the one the row's button names in `aria-controls`.

## 5. Revoke: the confirmation row

The confirmation row's layout, buttons, focus, Esc and errors stay exactly as BORG-438 built them. Only its words change for an MCP server's token, which nothing presents (ADR-0025 §7), so the app token's "The app can't reach the hub with it" isn't true. `tokenWording` gains the app's kind and the token's credential, so the row, the confirmation and the announcement can't disagree:

| Token                              | Question                                  | Second line                                                                                                                                                                                          | Announcement                                              |
| ---------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| MCP, no credential                 | "Revoke mailer's token `kpl_live_c1a8…`?" | "The hub stops calling mailer's tools from the next call, and rules that call them are refused. To connect it again, pair the server with `koopla pair --mcp`."                                      | "Token for mailer revoked."                               |
| MCP, with a credential (any state) | as above                                  | "The hub stops calling mailer's tools from the next call, and deletes the bearer token it keeps for mailer. To connect it again, pair the server with `koopla pair --mcp` and give the token again." | "Token for mailer revoked, and its bearer token deleted." |
| an app's or a CI token             | unchanged (BORG-438, BORG-482)            | unchanged                                                                                                                                                                                            | unchanged                                                 |

- `koopla pair --mcp` is `font-mono`, as `koopla test` is in the CI wording.
- The failure lines keep "The token still works." A failed revoke deleted nothing, so the bearer token is kept too.
- After a revoke the row is struck through as now, and its credential line reads "Bearer token deleted" (§2).

## 6. WCAG 2.1 AA

- **Contrast:** every pair is one `design/test/themes.test.ts` already checks in both themes. `text.primary`, `text.secondary`, `text.muted`, `text.subtle`, `status.warning`, `status.danger` and `accent.fg` on `bg.surface` and `bg.canvas` pass 4.5:1, and `text.on-accent` on `accent.default` does too. `border.field` and `border.control` reach 3:1 against both backgrounds (1.4.11, BORG-447). The `info` icon is decoration beside words.
- **Targets:** the line's button and the panel's Cancel and Save are 28px tall, the input and Show 32px, as on the rest of the page (2.5.8's 24px as house style).
- **Labels:** the input has a visible `<label>` (1.3.1, 3.3.2) and help text it is described by. Validation errors are text, linked with `aria-describedby` and `aria-invalid` (3.3.1), and say how to fix them (3.3.3). Buttons carry the app in their names and start with their visible text (2.5.3).
- **Not colour alone** (1.4.1): each credential state is words. The warning tone only adds to them.
- **Status messages** (4.1.3): the check, the save and a revoke go through the existing polite region; errors use `role="alert"`. A save that paused rules isn't only announced: it stays on screen until Done.
- **Reflow** (1.4.10): at 320px the line and the panel are as wide as the card (§1), the panel stacks into one column, hosts wrap, and the page never scrolls sideways. Only the table's own region does, as now.
- **Motion:** `rise` respects `prefers-reduced-motion`.
- **Timing** (2.2.1): nothing times out on the page. The hub's 10-second wait for the server ends in an error the operator can retry.

## 7. For the PR

- **Screenshots** at 1440×900 next to `artboards/dashboard/settings.png`: an MCP token row in each of the four states; the panel for Set, for Replace from `unreadable`, while checking, with a refused token, and saved with a paused rule; the MCP confirmation row with a credential; a revoked row's "Bearer token deleted". Add the panel at 375px, in both themes.
- **Tests:** the four states and which rows get a line (§1's table, including apps loading); the serving-token rule matches the hub's cases (none, one, several, revoked, a CI token); each check in §3.2 sends nothing; each failure in §3.5 with its copy and its ending for Set and Replace; the paused result and its links; every focus target in §4; the wording in §5; the secret in neither the query cache nor the mutation cache, and dropped on every path in §3.6; a sentinel token in no rendered text after a save; and an axe pass on each state of the line and the panel.
- **The board:** "Known issues in the canvas" in `design/README.md` has the line for this spec.
