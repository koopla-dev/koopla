# Dashboard: Create a CI token on Settings › Pairing and tokens (BORG-482)

No artboard draws this. It extends the Settings board (`source/Settings.dc.html`, `artboards/dashboard/settings.png`) and the BORG-438 build of it (`dashboard/src/pages/settings/`, `features/pairing/`). This spec covers the "Create CI token" button, the panel it opens, the secret that is shown once, how CI tokens read in the table and when revoked, every state, keyboard use, WCAG 2.1 AA, and the change to `cli/README.md`.

**Contract:** [ADR-0021 §3](../../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens). `POST /api/v1/tokens` with `TokenRequest` `{ "kind": "ci", "app": "<id>" }` (operator only) answers `201` with `CreatedToken` `{ secret, token }`, and an unknown app gets `404 app_not_found`. `GET /api/v1/tokens` lists CI tokens with `kind: "ci"`, a `kpl_ci_` prefix and `["contracts:check"]`. `DELETE /api/v1/tokens/{id}` revokes either kind.

**Reused, unchanged:** the card, header and rows of "App tokens", the confirmation row, `CopyButton`, the copy fallback, the section's one polite live region (`announce`), `focus-ring`, the 200 ms loading delay and every token named below. **No new design tokens.** The one new size, the select's width, goes in `dashboard/src/styles/theme.css` and names this spec.

---

## 1. Where it lives

```text
┌ App tokens ─────────────────────────────── 6 active  [ Create CI token ] ┐
├──────────────────────────────────────────────────────────────────────────┤
│ the panel (§2), only while it is open                                    │
├──────────────────────────────────────────────────────────────────────────┤
│ APP            SCOPES              CREATED   LAST USED                   │
│ budget         actions:serve …     Oct 3     1 min ago        [Revoke]   │
│ kpl_live_7b02…                                                           │
│ budget         contracts:check     Dec 7     Never            [Revoke]   │
│ kpl_ci_55f1…                                                             │
└──────────────────────────────────────────────────────────────────────────┘
```

- **The button sits in the "App tokens" header,** after "6 active", gap `12`. A CI token is one of the tokens in this table, so it is made where it is listed and revoked. The pairing card above stays as the board draws it. That card is how an app gets its own token, and a second primary action there would compete with "Create pairing code".
- **Style:** a secondary button, as the BORG-438 Retry is: `h-compact` (28px), padding `0 12`, radius `7`, 1px `border.control`, `bg.surface`, 12px `text.secondary`, `hover:bg.hover`. Give it `-my-4` so the header stays 52px tall, as on the board. The label is "Create CI token", with no icon.
- **The card keeps its title "App tokens".** Every CI token belongs to one app (ADR-0021 §3), so the title still describes every row.
- **Below 480px** the header wraps: the h2 on its own line, then "6 active" and the button with `justify-between`.

## 2. The panel

The button opens a panel inside the card, between the header and the table. It isn't a dialog: the page around it stays usable. The panel is a `div` with `id="ci-token-panel"`, a 1px `border.row` bottom edge, padding `16 20` and `bg.canvas`, the inset the pairing card's command pill uses. It opens with `rise` (`.25s`), which doesn't run under `prefers-reduced-motion`.

**While the panel is open, the header button is gone.** The panel has its own Cancel or Done, and the button can't throw away a secret that is still on screen. Closing the panel brings the button back and focuses it.

### 2.1 Choosing an app

```text
  New CI token
  It can check one app's contract before a deploy, and nothing else.

  App
  [ Choose an app            ▾ ]   [ Cancel ]  [ Create token ]
```

| Part             | Spec                                                                                                                                                                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Heading**      | `h3` "New CI token", 14px weight 600 `text.primary`, `tabIndex={-1}`, `outline-none`                                                                                                                                                                                                                                                                   |
| **Line**         | "It can check one app's contract before a deploy, and nothing else." 13px `text.muted`, `mt-4`                                                                                                                                                                                                                                                         |
| **Label**        | a visible `<label for>` "App", 12px `text.muted`, `mt-14`, `mb-6`                                                                                                                                                                                                                                                                                      |
| **Select**       | a native `<select>`, styled like the Apps page's group select: `h-32`, radius `8`, 1px `border.control`, `bg.canvas`, padding `0 8`, 13px `text.primary`, `font-mono` for the ids. Width `--width-ci-app: 280px` at `wide` and above, full width below. First option "Choose an app" with `value=""`, then every app id from `appsQuery`, sorted by id |
| **Cancel**       | secondary, as the header button                                                                                                                                                                                                                                                                                                                        |
| **Create token** | primary: `h-compact`, padding `0 12`, radius `7`, `accent.default`, 12px weight 600 `text.on-accent`, `hover:brightness-110`                                                                                                                                                                                                                           |
| **Error line**   | `role="alert"`, 12px `status.danger`, `mt-8`, `empty:sr-only`, as the pairing card's                                                                                                                                                                                                                                                                   |

- The select and the two buttons sit on one row, gap `8`, `flex-wrap`. Below `wide` (780px) the select takes the whole row and the buttons wrap under it, aligned right.
- **A native select** gives keyboard use, type-ahead and screen reader support for free, and a hub with 56 apps still works. Ids are listed as they are and never shortened. A 63-character id is cut off by the browser in the closed select and shows in full in the open list.
- **Every app is listed,** including one that already has a CI token. Several CI tokens for one app are allowed, for example while you rotate one, and each shows as its own row.
- **Nothing is chosen at first.** Pressing Create token with "Choose an app" selected doesn't send anything. It shows "Choose an app first." in the error line, sets `aria-invalid` on the select, links the line with `aria-describedby` and moves focus to the select. Choosing an app clears the error. Create token is never `disabled`, so it always explains itself.
- **Esc** anywhere in the panel works like Cancel, unless a request is in flight.

### 2.2 Creating

- Create token reads "Creating…" and gets `aria-disabled="true"` and `cursor-progress`, as "Create pairing code" does. Cancel and the select get `aria-disabled` too, and their handlers do nothing until the answer comes back. Esc does nothing.
- There's no spinner. A local hub answers in milliseconds.

### 2.3 Created: the secret, once

```text
  ✓ CI token for budget created
  Copy the secret now. It's shown only this once: when you close this,
  the hub can't show it again.

  ┌──────────────────────────────────────────────────────────────────┐
  │ kpl_ci_55f1c0e9a4…  (all 71 characters)                     [⧉]  │
  └──────────────────────────────────────────────────────────────────┘
  Store it as a secret in budget's CI and pass it to koopla test as
  KOOPLA_TOKEN. Set up koopla test in CI ↗

                                                              [ Done ]
```

| Part           | Spec                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Heading**    | `h3` "CI token for **budget** created", 14px weight 600 `text.primary`, the app id in `font-mono` inside `<bdi>`. A ✓ in `accent.fg` before it, `aria-hidden`. `tabIndex={-1}`, `outline-none`                                                                                                                                                                                                         |
| **Warning**    | "Copy the secret now. It's shown only this once: when you close this, the hub can't show it again." 13px `text.secondary`, `mt-4`, `id="ci-secret-note"`                                                                                                                                                                                                                                               |
| **Secret box** | `mt-12`, a flex row with gap `8`: radius `8`, 1px `border.row`, `bg.surface`, padding `8 8 8 12`. The secret in `font-mono` 12.5px `text.primary`, `break-all`, `select-all`, in full and never masked. `CopyButton` labelled "Copy secret", with `aria-describedby="ci-secret-note"`                                                                                                                  |
| **Next step**  | 12.5px `text.muted`, `mt-10`: "Store it as a secret in **budget**'s CI and pass it to `koopla test` as `KOOPLA_TOKEN`." Then a link "Set up koopla test in CI" to `https://github.com/koopla-dev/koopla/tree/main/cli#contract-tests-in-ci` in `accent.fg` with an underline, `target="_blank"`, `rel="noopener noreferrer"`, an ↗ that is `aria-hidden`, and the sr-only words "(opens in a new tab)" |
| **Done**       | secondary, aligned right, `mt-14`                                                                                                                                                                                                                                                                                                                                                                      |

- **The link opens a new tab** because leaving this page loses the secret. The docs site (P3) replaces the URL when it exists.
- **The secret lives only in the panel's React state.** It is removed from `CreatedToken` before anything reaches the query cache. Only `token` goes in, through `setQueryData` on `queryKeys.tokens` followed by an invalidate. It is never logged, never put in a URL, and never stored in `localStorage` or `sessionStorage`. Done, Esc, leaving the page and unmounting all drop it. Unlike the pairing code (BORG-438 §2), it doesn't outlive the page: the hub's master credential is used to make it, it never expires, and showing it again later would break the promise the warning makes.
- **Esc does nothing** in this state, so a key pressed out of habit can't lose the secret. Done is the only way to close the panel.
- **There's no "leave the page?" prompt.** If the secret is lost, you revoke the token and make another, which takes two clicks. The warning says so before it can happen.
- **Copy:** the same flow as the pairing card. A ✓ shows for 1.5 s and the live region says "Secret copied". When the clipboard isn't available, for example on plain HTTP at a LAN address, the secret's text gets selected and the error line (`role="alert"`, under the box) says "Copy didn't work. The secret is selected: press ⌘C." with the platform's shortcut from `copyShortcut`.
- **The new row** appears in the table at once, under its app as the list orders it, with "Never" in Last used. Its count goes into "N active".
- **Revoked before Done:** when this token's row is revoked on this visit, the secret box and the next-step line are replaced by "This token was revoked. Its secret no longer works." in 13px `text.muted`, and Done stays.

### 2.4 Errors

The error line under the controls (§2.1) shows these, and the panel stays in its choosing state with the chosen app kept, so trying again is one click:

| Cause                                   | Message                                                                                                                                                           |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `404 app_not_found`                     | "budget isn't on the hub any more. Choose another app." The apps query is invalidated, so the select drops it. The choice resets to "Choose an app"               |
| `NetworkError`                          | "Couldn't reach the hub. Try again." The tokens query is invalidated as well, because a token whose answer was lost shows up in the list and can be revoked there |
| `401`                                   | the shell's signed-out handling, as every other request does                                                                                                      |
| any other `ApiError` or a broken answer | "Couldn't create the token: {message}." with the message's own final full stop removed first, as the revoke error does                                            |

### 2.5 The apps the select needs

| `appsQuery`           | The panel shows                                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pending, under 200 ms | the choosing layout with an empty select, as below                                                                                                                      |
| pending, after 200 ms | the select has one option, "Loading apps…", and `aria-busy`. Create token is `aria-disabled`                                                                            |
| error                 | in place of the select row: "Couldn't load the apps." in 13px `text.primary`, the error's message in 12.5px `text.muted`, then Retry (BORG-438's Retry) and Cancel      |
| success, no apps      | in place of the select row: "No apps yet. Pair an app first: a CI token checks one paired app's contract." in 13px `text.muted`, then Cancel. Focus goes to the heading |
| success               | §2.1                                                                                                                                                                    |

Whether the token table is loading, empty or failed doesn't change the header button: it depends only on apps.

## 3. CI tokens in the table

The board's "CI contract tests" row is sample data. The board will be fixed: see "Known issues" in `design/README.md`. A CI token's row is an ordinary token row:

- **App column:** the app id, with `kpl_ci_55f1…` under it. **Scopes:** `contracts:check`. **Created / Last used:** as for any token, "Never" until CI first uses it.
- **No extra badge.** The `kpl_ci_` prefix and the single `contracts:check` scope tell it apart, as on the board. It sorts with its app's other tokens, newest first (`tokens.ts`).
- **Revoke's accessible name** names the kind: "Revoke CI token for budget (kpl_ci_55f1…)". An app token keeps "Revoke token for budget (kpl_live_3f9a…)".
- **The confirmation row for a CI token:**
  - "Revoke budget's CI token `kpl_ci_55f1…`?"
  - "`koopla test` can't check with it from its next run. The app itself keeps working."
  - The buttons, focus, Esc and errors stay exactly as BORG-438 built them. The failure lines say "The token still works." as they do now.
- **Announcements:** "CI token for budget revoked." An app token keeps "Token for budget revoked."
- **The wording is chosen by `token.kind`,** in one function next to `format.ts`, so the row, the confirmation row and the announcement can't disagree.

## 4. Keyboard and focus

| Moment                          | Focus goes to                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Create CI token is pressed      | the select. When apps are loading, failed or empty: the panel's heading                                                                     |
| Create token with no app chosen | the select (§2.1)                                                                                                                           |
| the token is created            | the "CI token for budget created" heading. A screen reader reads it, and the next Tab reaches Copy secret, whose description is the warning |
| Cancel, Esc (§2.1) or Done      | the Create CI token button, which is back in the header                                                                                     |
| a request fails                 | stays where it was. The alert line is announced                                                                                             |

- **Tab order** follows the DOM: the header button, then the panel (select, Cancel, Create token, or Copy secret, the link, Done), then the table's scroll region and its rows. The panel comes before the table in the DOM as well as on screen.
- The header button has `aria-expanded="false"` and `aria-controls="ci-token-panel"`. It is only rendered while the panel is closed, so it never shows `true`.
- The panel is a `section` with `aria-labelledby` pointing to its heading, so screen reader users can find it as a region.
- **Nothing is trapped.** The panel isn't modal, so Tab can leave it.

## 5. WCAG 2.1 AA

- **Contrast:** every text and background pair here is one the Settings page and the shell spec already check. `text.primary`, `text.secondary` and `text.muted` on `bg.canvas` and `bg.surface`, `text.on-accent` on `accent.default`, and `status.danger` and `accent.fg` on `bg.canvas` all pass 4.5:1 in both themes. The select's and buttons' `border.control` against the background reaches 3:1 (1.4.11), as the Apps page's select does.
- **Targets:** buttons are 28px tall, the copy button is 24px and the select is 32px. That matches the page and meets 2.5.8's 24px (a WCAG 2.2 criterion, applied here as house style).
- **Labels:** the select has a visible `<label>` (1.3.1, 3.3.2). The validation error is text, linked with `aria-describedby` and `aria-invalid` (3.3.1). Nothing relies on colour alone: the ✓ also has words, and errors are words.
- **Status messages** (4.1.3): copy and revoke results go through the existing polite region, and errors use `role="alert"`. Creating a token isn't announced separately, because focus moves to its heading.
- **Reflow** (1.4.10): at 320px the panel stacks into one column, the secret wraps with `break-all`, and the page never scrolls sideways. Only the table's own region scrolls, as it does now.
- **Motion:** `rise` respects `prefers-reduced-motion`.
- **Timing:** the secret never times out (2.2.1). It stays until Done.

## 6. `cli/README.md`

Replace "### 1. Make a CI token" with:

> ### 1. Make a CI token
>
> A CI token checks one app's contract and can do nothing else. In the hub's dashboard, open **Settings › Pairing and tokens** and press **Create CI token** in App tokens. Choose the app and copy the secret, `kpl_ci_` and 64 hex characters. It's shown only once. Make one per app.
>
> The token is listed under its app on the same page, where you can revoke it.
>
> Never put the operator token in CI: it can change everything on the hub.

The `curl` example goes, and so does `DELETE /api/v1/tokens/{id}`: the dashboard does both jobs, and ADR-0021 §3 still documents the API. Steps 2 and 3 stay as they are.

## 7. For the PR

- Take screenshots at 1440×900 next to `artboards/dashboard/settings.png`: the panel choosing an app, the created state with the secret, a CI token row, and its confirmation row. Add the panel at 375px wide.
- In `design/README.md`, update the line under "Known issues in the canvas" that says "the button that creates one is BORG-482". It should say that the board has no "Create CI token" button or panel, and that this spec draws both. Add them to the board.
- Tests: the secret is never in the query cache or storage; Esc does nothing while the secret shows; each focus target in §4; the CI wording in §3; the four errors in §2.4; and an axe pass on each state of the panel.
