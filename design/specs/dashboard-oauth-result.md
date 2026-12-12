# Dashboard: the OAuth sign-in result page, `/oauth/result` (BORG-507)

No artboard draws this. After someone signs the hub in to an MCP server's authorization server, the hub's callback sends their browser here with `303 See Other` ([ADR-0034](../../docs/adr/0034-mcp-oauth-discovery-registration-callback-and-refresh.md) §5, §13). The page says how the sign-in ended and where to go next. It is the dashboard's one page outside the sign-in gate. "Known issues in the canvas" in [`../README.md`](../README.md) lists it for the board.

It uses only the canvas's existing pieces: the sidebar's `Logo`, `PageHeader`'s type scale, and the tokens named below. **No new design tokens.**

The sign-in starts in one of two places, and this page serves both: `koopla pair --mcp` ([`cli-pair.md`](cli-pair.md) §9.8) and the sign-in panel in Settings ([`dashboard-settings-server-credential.md`](dashboard-settings-server-credential.md) §8). The person who lands here may be in a different browser from either, with no session.

Sample data is made up: the server `mailer`.

---

## 1. What it reads, and what it doesn't

- **Only its query:** `outcome`, `app` and `reason` (ADR-0034 §5).
  - `outcome` is `connected` or `failed`.
  - `reason` is one of `denied`, `refused`, `token_request_failed`, `tools_unlisted` and `expired`, and only means something with `failed`.
  - `app` must match the app id pattern from `@koopla/spec` (lowercase letters, digits and hyphens, starting with a letter, up to the spec's length). Anything else is treated as missing.
- **It calls no API,** not even `/api/v1/hub`, and opens no stream. It doesn't know the hub's name, the authorization server, or whether the sign-in really happened.
- **Anyone can link here,** so the page never says more than its query, and never shows a value from it except a valid app id. An unknown `outcome`, or `failed` with an unknown or missing `reason`, gets §3's generic page. Extra parameters are ignored.
- **The code and the state never reach it.** The callback's `303` carries neither, and its `Referrer-Policy: no-referrer` keeps them out of `document.referrer` (ADR-0034 §14).

## 2. Layout

Not the shell: no sidebar, no hub card, no command palette and no sign-in panel. The shell would try to reach the hub and might show "Signed out", which isn't what this page is about.

```text
┌───────────────────────────────────────────────────────────────────┐
│                                                                   │
│                ◎◎ koopla                                          │
│                                                                   │
│                ✓  Signed in. mailer is connected.     (h1, 24px)  │
│                                                                   │
│                The hub can now call mailer's tools with the       │
│                access you allowed.                                │
│                                                                   │
│                You can close this tab. The terminal or the        │
│                dashboard where you started shows the result too.  │
│                                                                   │
└───────────────────────────────────────────────────────────────────┘
```

- **The page:** `bg.canvas`, full height. One column as wide as the sign-in panel, `--width-sign-in` (480px, `dashboard-sign-in.md` §3), centred horizontally, padding `120 24 48`. No new sizes.
- **Logo:** the sidebar's `Logo`, as it renders there, in a `<header>`, `mb-32`. It says whose page this is, since the person arrives from another site.
- **Heading:** `h1`, `PageHeader`'s style: 24px weight 600, `tracking--25`, `text.primary`. Before it, for `connected` only, a ✓ in `accent.fg`, `aria-hidden`, gap `10`. For `failed`, the `info` icon (20px, stroke 1.7, `aria-hidden`) in `status.warning`. The generic page has no mark.
- **Body:** 14px `text.secondary`, `mt-12`, line height as body text elsewhere. The app id is `font-mono` 13px `text.primary` inside `<bdi>`.
- **Next step:** 13px `text.muted`, `mt-16`.
- **Nothing to click.** No button: `window.close()` doesn't work on a tab the person opened from a link, and a button that fails is worse than none. No link to the dashboard: the person who started from Settings already has it open, and the one who started from a terminal may not be signed in here.
- **Theme:** the stored theme, else `prefers-color-scheme`, as the dashboard picks it (BORG-403), read without the shell.
- **Below 640px** the column is the screen's width less the padding. Nothing scrolls sideways at 320px.

## 3. Copy, per outcome

`{app}` is the app id when valid; without one, the server's words in brackets are used.

| Query                            | Document title             | Heading                                                                          | Body                                                                                                                                            | Next step   |
| -------------------------------- | -------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `outcome=connected`              | "Signed in · Koopla"       | "Signed in. {app} is connected." (no app: "Signed in. The server is connected.") | "The hub can now call {app}'s tools with the access you allowed." (no app: "…call the server's tools…")                                         | **Done**    |
| `failed`, `denied`               | "Access denied · Koopla"   | "Access wasn't allowed"                                                          | "You denied access, so the hub didn't connect to {app}. Nothing changed."                                                                       | **Again**   |
| `failed`, `refused`              | "Sign-in refused · Koopla" | "The sign-in was refused"                                                        | "{app}'s authorization server refused the sign-in. Nothing changed."                                                                            | **Again**   |
| `failed`, `token_request_failed` | "Sign-in failed · Koopla"  | "The sign-in didn't finish"                                                      | "{app}'s authorization server didn't give the hub a token after you signed in. Nothing changed."                                                | **Again**   |
| `failed`, `tools_unlisted`       | "Sign-in failed · Koopla"  | "{app} didn't accept the sign-in"                                                | "The hub signed in, but {app} didn't list its tools with that access. Check that the account you signed in with can use them. Nothing changed." | **Again**   |
| `failed`, `expired`              | "Sign-in expired · Koopla" | "This sign-in has expired"                                                       | "A sign-in lasts 10 minutes, and ends if the hub restarts. Nothing changed."                                                                    | **Again**   |
| anything else                    | "Sign-in · Koopla"         | "Nothing to show"                                                                | "This page shows how a sign-in to an MCP server ended, and this link doesn't say."                                                              | **Unknown** |

**Next steps:**

- **Done:** "You can close this tab. The terminal or the dashboard where you started shows the result too."
- **Again:** "Close this tab, and start again from the terminal or the dashboard. The terminal shows what went wrong too."
- **Unknown:** "Check the terminal or the dashboard where you started the sign-in."

- **"Nothing changed"** is true for every failure: a failed sign-in stores nothing and leaves the current credential as it was (ADR-0034 §7).
- **The page doesn't name the authorization server or its error code.** The query doesn't carry them, and the CLI and Settings show both.
- **"Done" points back**, so the person checks the real answer, which a forged link can't change.
- **No-app wording:** "the server" for `{app}`, "the server's" for `{app}'s`, and "The server didn't accept the sign-in" as `tools_unlisted`'s heading.

## 4. Keyboard, screen readers and WCAG 2.1 AA

- **Nothing to focus.** On load, focus stays on the document. The `h1` is the first heading, and the document title says the outcome, so a screen reader reads it first.
- **Landmarks:** one `<main>` holding the heading and text. The logo sits in a `<header>` before it.
- **Language:** the dashboard's `lang="en"` holds.
- **Contrast:** `text.primary`, `text.secondary` and `text.muted` on `bg.canvas`, `accent.fg` and `status.warning` on `bg.canvas`: pairs `design/test/themes.test.ts` already checks in both themes.
- **Not colour alone** (1.4.1): the heading's words carry the outcome; the mark is decoration.
- **Reflow** (1.4.10) and **text spacing** (1.4.12): one column of text with no fixed heights, so it reflows at 320px and with spacing overrides.
- **Page titled** (2.4.2): the document title differs per outcome.

## 5. For the build

- **Route:** `/oauth/result`, outside the root route's `Shell` (`dashboard/src/routes.tsx` gains a layout without it), and outside the sign-in gate. Its `validateSearch` keeps `outcome`, `reason` and `app` only when they're in their closed sets or match the pattern, and drops everything else.
- **The hub** serves it as it serves any dashboard path. Its HTML gets the same headers as the rest of the dashboard.
- **Tests:** each row of §3 with and without `app`; an `app` that fails the pattern (`../x`, `<b>`, a 300-character id) treated as missing; an unknown `outcome` and `failed` without `reason`, both §3's last row; extra parameters ignored; no request at all (a fetch spy and no `EventSource`); the document title per row; and an axe pass on each row in both themes.
- **Screenshots** at 1440×900 and 375px, in both themes: `connected`, `denied`, `expired` and the generic page.
