# Dashboard: sign-in and the signed-out state (BORG-445)

The canvas has no sign-in board, so this spec is the target until it gets one ("Known issues in the canvas" in [`../README.md`](../README.md)). It uses only the canvas's existing patterns and tokens: the shell from the BORG-403 shell spec, the Settings artboard's section, field and primary button (`source/Settings.dc.html`, General), and the reconnect banner. Token names are `tokens.json` paths; each one is a utility from `@koopla/design/tailwind.css`.

The session contract is [ADR-0007 §3 and §7](../../docs/adr/0007-hub-authentication-pairing-tokens-and-scopes.md#3-the-operator): `POST /api/v1/session` with the operator token as a bearer sets an `HttpOnly` cookie, and the stream closes when the session stops working.

**Rule:** signed out is not offline. "Offline" stays reserved for a hub that can't be reached. A signed-out or expired session never shows the danger tone, "Offline" or "Error".

**Non-goals:** a sign-out button, token rotation in the UI, and multi-user accounts (BORG-427).

**Members (BORG-427):** the field also takes a member token. [`dashboard-settings.md`](dashboard-settings.md) §7 replaces this spec's copy, and §1.2 adds Sign out to the sidebar footer. Everything else here holds.

---

## 1. Where sign-in lives

Sign-in is not a route. When the dashboard is signed out, the shell stays, and `<main>` shows the sign-in panel (§3) instead of the page at the current URL.

- **The URL is kept.** Signing in renders the page the URL names, so a bookmark or a deep link such as `/apps?q=shop` lands where it pointed. Nothing redirects.
- **The nav still works.** Every page shows the sign-in panel while signed out. The current item is marked as usual. No counts show (shell spec §2: no count without data).
- **Why not a full-page screen without the sidebar:** an expired session would tear the frame down under the user, and the hub card is where the dashboard already says how it stands with the hub (§2).

```text
┌──────────────┬───────────────────────────────────────────────────────┐
│ ◎◎ koopla    │ [banner slot: §4, only after a session ends]          │
│              │                                                       │
│ ┌──────────┐ │ Sign in                                   (h1, 24px)  │
│ │[H]· Hub  │ │ Paste the operator token to open this hub's dash…     │
│ │Signed out│ │                                                       │
│ └──────────┘ │ ┌─ section, max 480px ──────────────────────────────┐ │
│              │ │ Operator token                                    │ │
│  Overview    │ │ [ kpl_op_…                          ] [ Show ]    │ │
│  Apps        │ │ koopla-hub printed it in its terminal the first … │ │
│  Rules       │ │                                       [ Sign in ] │ │
│  …           │ │ ───────────────────────────────────────────────── │ │
│              │ │ Lost it? Run koopla-hub --reset-operator-token …  │ │
│              │ └───────────────────────────────────────────────────┘ │
└──────────────┴───────────────────────────────────────────────────────┘
```

## 2. Hub card and shell when signed out

A new row in the shell spec §2 hub card table:

| Health state                                    | Dot                              | Line under the name | Accessible name of the card |
| ----------------------------------------------- | -------------------------------- | ------------------- | --------------------------- |
| Signed out (the hub answered `401` on any call) | `text.subtle`, still (`neutral`) | "Signed out"        | "hub.local, signed out"     |

- **The name** is the last hub name this page load received, or "Hub" when there is none (a fresh browser: every `/api/v1` read needs a credential, so the hub's name is unknown). The tile shows its initial, as today.
- **No danger tone and no "since" time.** Neutral is the same still dot as Connecting; the line writes the state out, so colour never carries it alone.
- **The reconnect banner stays hidden** while signed out (as today for `unauthorized`). The signed-out notice (§4) uses the same slot.
- **Document title:** "Sign in · hub.local · Koopla", or "Sign in · Koopla" when the name is unknown. It replaces the page's label.
- **Command palette (⌘K)** still opens. Pages and Theme work as usual. Under the Apps group label, one muted row (`text.subtle`) in place of the Apps and Rules results: "Sign in to search apps and rules." No Retry link.

**What signs the dashboard out:** a `401` from the stream or from any API request, and a `403` from the stream (which a browser session can't get, so it stops the retries rather than showing "Offline"). A `403` from any other request does not: it is the page's own error state. A session that ends while the stream is open (ADR-0007 §7) shows as a drop, then a `401` on the next attempt, about a second later. The shell spec's 2 s grace period already keeps "Reconnecting…" from flashing in between; keep it that way.

**First load:** until the first stream attempt settles (a hub message, a `401`, or a failure, so at most the 5 s connect timeout), `<main>` renders nothing and the hub card says "Connecting…". A fresh browser then goes straight to sign-in, without a page header flashing first.

## 3. The sign-in panel

### Layout

| Part             | Spec                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page header      | The shell's: h1 "Sign in" at 24px semibold, letter-spacing `-25`, `tabIndex={-1}`. Subtitle 13px `text.subtle`, `4` above it: "Paste the operator token to open this hub's dashboard." No actions on the right.                                                                                                                                   |
| Section          | Settings' General section: `<form>` with 1px `border.default`, radius `16`, `bg.surface`, padding `22`, gap `18`. Width 100% up to a new named size, `--width-sign-in: 480px`, in `dashboard/src/styles/theme.css` (comment: "BORG-445 sign-in spec §3"). Left-aligned under the header, like every page's content. No h2: the h1 names the form. |
| Field            | Settings' label look: 13px `text.muted`, text "Operator token", `6` above the row. The `<label>` is linked with `for`/`id` rather than wrapping, so the Show button's text doesn't join the input's name. Then a row, gap `8`: the input (flex 1) and the Show button.                                                                            |
| Input            | Settings' Public URL field: `h-field` (38px), padding `0 12`, 1px `border.field` (BORG-447), radius `9`, `bg.canvas`, mono 13px `text.primary`. Placeholder "kpl_op_…" in `text.subtle`. Focus: the focus ring (shell spec §6).                                                                                                                   |
| Show button      | `h-field`, padding `0 12`, 1px `border.control`, radius `9`, no fill, 13px `text.secondary`; hover `bg.hover` over `200`. Text "Show", or "Hide" while the token is visible.                                                                                                                                                                      |
| Help line        | Under the row, `6` above it: 12.5px `text.subtle`: "koopla-hub printed it in its terminal the first time it started."                                                                                                                                                                                                                             |
| Error line       | Between the row and the help line, `6` above it, only when there is an error: the ✕ icon (14px, stroke 2, as in the banner) and 12.5px `status.danger`, gap `6`. The input's border turns `status.danger`.                                                                                                                                        |
| Actions          | Settings' Save row: right-aligned. Primary button "Sign in": `h-field`, padding `0 18`, radius `9`, `accent.default` fill, `text.on-accent`, 14px semibold, with the canvas's `.btn` motion (lift 1px on hover, press on active; none under reduced motion).                                                                                      |
| Lost-token note  | A 1px `border.row` divider, then 13px `text.muted`: "Lost it? Run `koopla-hub --reset-operator-token` on the hub's machine, with the same `--db` the hub uses. It prints a new token and signs out every browser." Both commands in mono 12px `text.secondary`. Plain, selectable text: no copy button.                                           |
| Narrow (< 780px) | The section takes the full width of main. Nothing else changes.                                                                                                                                                                                                                                                                                   |

Both themes come from the tokens as they are. Every colour pair above is in `design/test/themes.test.ts`; BORG-447 added `border.field` on the field's surroundings.

### States

| State                           | What shows                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default                         | Empty input with its placeholder, help line, "Sign in" enabled. A click on "Sign in" with an empty field shows the empty error, so the button is never disabled for missing input.                                                                                                                                     |
| Token hidden or shown           | The input is `type="password"` by default, so the secret isn't on screen. "Show" switches it to `type="text"`, and the button reads "Hide". Focus stays on the button.                                                                                                                                                 |
| Submitting                      | "Signing in…" on the button, which is disabled. The input becomes `readOnly` (not disabled, so focus stays in it) and the form gets `aria-busy="true"`. No spinner.                                                                                                                                                    |
| Error                           | The error line (copy below). The field keeps its value so the user can fix it, gets `aria-invalid="true"` and is described by the error line, then the help line. Focus goes to (or stays in) the input. The error clears as soon as the value changes.                                                                |
| Success (`204`)                 | The panel is replaced by the page at the current URL, and focus moves to that page's h1, as after a navigation. The hub card goes Connecting…, then online. The banner shows nothing: "Back online" is only for a drop. The token is cleared from component state at once (ADR-0007 §3: the dashboard never keeps it). |
| Signed out after a session ends | As Default, with the signed-out notice (§4) in the banner slot.                                                                                                                                                                                                                                                        |

### Input handling

- Trim whitespace and line breaks before checking: the hub prints the token indented by two spaces, and terminal copies often carry a newline.
- Check the format on submit only, never while typing. A well-formed token is `kpl_op_` followed by 64 lowercase hex characters (ADR-0007 §2). Only a well-formed token is sent.
- `autocomplete="current-password"`, `name="token"`, `spellcheck="false"`, `autocapitalize="off"`, `autocorrect="off"`. A password manager may offer to save it: that is the right place for this secret.
- Pasting never submits on its own; Enter in the field submits.

### Copy

| Case                                                           | Error line                                                                                                              |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Empty                                                          | Paste the operator token first.                                                                                         |
| An app token (`kpl_live_…`)                                    | That's an app token. Sign in with the operator token, which starts with `kpl_op_`.                                      |
| Any other malformed value, a pairing code included             | That isn't an operator token. It starts with `kpl_op_` followed by 64 letters and digits.                               |
| `401 unauthenticated`                                          | The hub didn't accept this token. If the token was reset, use the new one.                                              |
| `403 cross_origin`                                             | The hub only accepts sign-in from its own address. Open the dashboard at the address koopla-hub serves, then try again. |
| No answer (`NetworkError`)                                     | Couldn't reach the hub. Check that koopla-hub is still running, then try again.                                         |
| Any other status (the line shows the real one in place of 500) | The hub couldn't sign you in (error 500). Try again in a moment.                                                        |

The `401` copy never says whether a token was revoked or unknown; ADR-0007 §8 keeps that from an attacker, and the dashboard can't tell either.

## 4. Signed-out notice (session ended)

When this page load was signed in (it had received a hub message) and then gets a `401`, a notice shows in the banner slot, the first child of `<main>`, above the sign-in header.

- **Look:** the reconnect banner's neutral tone (`bg.surface`, 1px `border.default`, radius `12`, padding `10`/`14`, 13px, slide-in over `200`). No icon, no button, no danger tone.
- **Copy:** **Signed out of hub.local.** Your session ended or the operator token was reset. Sign in to pick up where you left off.
- It stays until sign-in succeeds. A fresh browser never sees it: a first visit is not an ending.
- **Announcement:** the banner's polite live region says "Signed out of hub.local" once. No `role="alert"`: nothing is broken.
- **Focus:** if focus was inside `<main>` (whose content just went away), it moves to the "Sign in" h1. Otherwise it stays where it was, the palette included.

## 5. Keyboard and screen readers (WCAG 2.1 AA)

- **Tab order in main:** input, Show, Sign in. The h1 is focusable by script only. The lost-token note has no controls.
- **First load:** the input gets focus (`autoFocus`): pasting the token is the only thing to do. This is the one exception to the shell's "never move focus on first load", and it applies only to the sign-in panel.
- **Enter** in the input submits. Esc does nothing.
- **Show button:** its accessible name is "Show token" or "Hide token", which contains its visible text (2.5.3). It has no `aria-pressed`, because its text changes.
- **Errors (3.3.1, 3.3.3):** the error line has `role="alert"` so it is read once even though focus doesn't move; it is linked by `aria-describedby="<error id> <help id>"`. The message says how to fix it.
- **Labels (1.3.1, 3.3.2):** a real `<label>` linked to the input with `for`/`id`; the placeholder is never the label.
- **Contrast:** every text pair is in `themes.test.ts` in both themes (error text `status.danger` on `bg.surface`: 8.3:1 in dark, 6.7:1 in light). The input's border follows the canvas (see the known issue on field boundaries in `../README.md`).
- **Reduced motion:** no slide on the notice and no lift on the button.
- **Tab return:** when the window becomes visible again (`visibilitychange`) while signed out, the dashboard tries the stream once, silently. If the user signed in in another tab, this tab comes back on its own. A `401` changes nothing on screen.

## 6. Tests the build needs

- A fresh hub in e2e: open `/`, see "Hub, signed out" on the card and no "Offline" anywhere, paste the printed token, reach Overview with the card online. Screenshots of the panel (default, error) and the signed-out card in both themes go in the PR.
- Unit: each error case above with its copy, trimming, the app-token case, Show/Hide, submitting, focus after success and after a session ends, the title, and the palette's signed-out row.
- axe on the panel in its default and error states.
