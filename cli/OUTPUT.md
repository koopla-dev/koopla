# CLI output spec

The values the CLI's output kit implements: symbols, colours, modes, errors, prompts, long data and the blocks every command prints. Written by the Designer on BORG-399 from the "CLI style guide" and "koopla --help and errors" artboards. [ADR-0006](../docs/adr/0006-cli-structure-output-kit-and-errors.md) sets the structure that holds these values; `src/kit/` implements them.

Change this file and the artboard together. A new glyph, colour role or error layout lands here first.

Sources: the "CLI style guide" artboard (`design/artboards/cli/style-guide.png`, `design/source/CliStyle.dc.html`, all three tabs) and the "koopla --help and errors" artboard (`design/source/CliHelp.dc.html`). The design README lists both as built in BORG-399, so this spec covers help and errors too. The spec also draws on the init, pair, rules apply and test boards (`CliInit`, `CliPair`, `CliRules`, `CliTest`), so the kit can build them without changes. The design rule behind all of it: **every line says what happened, shows where things came from, and output ends with what to do next.**

## 1. Symbols, one meaning each

| Glyph | Meaning              | Colour       | Plain word (§4) | Notes                                                                                                                |
| ----- | -------------------- | ------------ | --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `✓`   | done                 | green        | `ok`            |                                                                                                                      |
| `✕`   | failed               | red          | `fail`          | heads an error block too (word: `error`)                                                                             |
| `!`   | needs a look         | yellow       | `warn`          | never changes the exit code                                                                                          |
| `↻`   | retrying             | default fg   | `retry`         | progress, so it goes to stderr                                                                                       |
| `●`   | live, online         | green        | `live`          | only this meaning (see canvas issue C2)                                                                              |
| `○`   | offline              | bright black | `off`           |                                                                                                                      |
| `›`   | your answer (prompt) | green        | —               | prompts exist only in a TTY                                                                                          |
| `→`   | flows to; becomes    | default fg   | `->`            | e.g. `shop.refund.created → mailer.send_email`. In a plan's change detail it reads "becomes": `retry.attempts 3 → 5` |
| `┃`   | next steps           | green        | `next`          |                                                                                                                      |

These glyphs come from the other boards. They are allowed only in the role shown:

- Plan markers `+` added (green), `~` changed (yellow), `-` removed (red). Plain words are `add`, `edit` and `del`. A rule the plan leaves paused takes `!`, in its "needs a look" role ([`cli-rules.md`](../design/specs/cli-rules.md) §2.6).
- Inside an active multi-select prompt only: `◉` selected (green) and `◯` not selected (bright black, whole row). Under a list that scrolls, `↑ 3 more · ↓ 43 more` in bright black says what's hidden (plain: `3 more above, 43 more below`).
- Separators: `·` between details (plain: `, `). The spinner frames are in §6.

These are allowed in `koopla dev` only, its full screen and its log ([`cli-dev.md`](../design/specs/cli-dev.md) §12.1):

| Glyph             | Meaning                                        | Colour       | Plain word |
| ----------------- | ---------------------------------------------- | ------------ | ---------- |
| `◌`               | waiting: sending, or queued for an offline app | bright black | `wait`     |
| `❚`               | paused                                         | bright black | `pause`    |
| `–`               | nothing happened: no rule, not checked         | bright black | `none`     |
| `▁▂▃▄▅▆▇█`        | sparkline, scaled to its own maximum           | as its row   | hidden     |
| `╭╮╰╯─│ ┏┓┗┛━┃ │` | pane frames and the status bar's separators    | as §2's note | `+ - \|`   |

`┃` in a frame is a frame, not the Next mark: the full screen never shows a Next block. Without UTF-8 the focused pane's frame is `+`, `|` and `=` for its top and bottom.

Nothing else. A new glyph goes into this table and the ADR first.

## 2. Colour: 16 ANSI colours, mapped to `design/tokens.json`

| Role                                                     | Token                                              | Design value      | ANSI (SGR)                    |
| -------------------------------------------------------- | -------------------------------------------------- | ----------------- | ----------------------------- |
| green: done, live, commands to copy                      | `color.terminal.green` → `color.accent.default`    | #C5F26B           | 32                            |
| red: failed, breaking                                    | `color.terminal.red` → `color.status.danger`       | #FF8A7A           | 31                            |
| yellow: warnings that don't stop the run                 | `color.terminal.yellow` → `color.status.warning`   | #F5C26B           | 33                            |
| blue: links, paths, types                                | `color.terminal.blue` → `color.status.info`        | #9DB7FF           | 34                            |
| bright black: details and hints                          | `color.terminal.bright-black` → `color.text.hint`  | #6E7480           | 90                            |
| bold white: the subject of the line                      | `color.terminal.bold-white` → `color.text.primary` | #ECEDEF           | **1 only (bold, default fg)** |
| body text (`text.secondary`, `text.muted` on the boards) | none                                               | #C9CDD4 / #9BA1AC | none: default fg              |

Decisions:

- **"Bold white" is printed as bold in the default foreground, never SGR 37.** White on a light terminal theme is invisible. On dark themes, bold default looks the same as the artboard.
- Only the five colours above plus bold. No backgrounds (one exception below), no 256-colour or truecolor (even where the terminal supports it), no italics or underline. The user's theme decides the real hues, so the CLI stays readable on every theme. Font weight 500 on the boards (symbols, coloured words) is normal weight. Weight 600 is bold.
- **The exception: `koopla dev`'s full screen** ([`cli-dev.md`](../design/specs/cli-dev.md) §12) has a status bar and a selected row in black on a green background (SGR 30 and 42), the bar's `koopla dev` segment in green on black (32 and 40), and key caps in reverse video (7). Only ANSI green and black, so the user's theme still decides the hue. With `NO_COLOR` or `--no-color` the bar is reverse video and bold, the selection reverse video, the segment bold, and frames keep their weight without colour. Nothing else uses a background.
- Every styled span closes with its own reset before the next span and before every newline. Colour never carries across lines, so `grep` and `less -R` stay clean.
- Meaning never relies on colour alone: every coloured line starts with a symbol (pretty) or a word (plain).
- Per ADR-0002 §4 the CLI hardcodes the ANSI names and does not import `@koopla/design`. A snapshot test asserts the role → ANSI table above, so a change to the tokens' roles shows up in review.

Which text gets which colour, as on the boards:

- Subject (file, app@version, field path, rule name, the error's "what happened"): bold.
- Verb and body text: default fg. Verbs are past tense in results ("wrote", "Published", "Applied") and present participle in spinners ("Publishing manifest").
- Detail after the subject (counts, timings, sources): bright black, separated by `·`. **Nothing you need in order to act is only in bright black.** Advice that follows like a detail (`t.advice`) keeps the separator and the default fg: `Didn't compare with the code · install the app's dependencies to compare`.
- Commands to copy: green. URLs, and paths and types outside the dim detail: blue (`http://localhost:7400/apps/shop`, `any`). A path that is the subject is bold, not blue.
- A verdict in words takes its symbol's colour: `t.bad` red (`breaking`, `4 breaking changes`), `t.good` green (`No breaking changes`), `t.attention` yellow (a breaking change no rule uses). They sit beside a symbol of the same colour, so the meaning never rests on colour alone.

## 3. Anatomy of a result line

```
✓ wrote koopla.json   3 actions · 2 events · 5 schemas
│ │     │             └ detail: bright black, never needed to act
│ │     └ subject: bold
│ └ verb, past tense: default fg
└ symbol: coloured by meaning
```

- symbol, one space, verb, one space, subject. Then at least 2 spaces and the detail. When results sit in a block, details line up in one column (§8).
- The style guide's voice rules apply to every string: specific numbers ("Applied in 0.3s", never "Success!!"), plain words ("Can't reach a hub at localhost:7400", never "ECONNREFUSED 127.0.0.1:7400"), no trailing full stops on result lines, no exclamation marks.
- **An empty result the command needed is never a quiet `✓`.** When a step finds nothing and the rest of the run depends on it, the line is a `!` warning with the likely cause and a fix line that gives the next command. For example, `koopla init`'s `W-NOTHING-FOUND` and `W-SDK-UNRESOLVED` ([`cli-init.md`](../design/specs/cli-init.md) §1.1). An empty result that is a fine outcome, such as "nothing to change", stays `✓`.

## 4. Four output modes

The mode is chosen **per stream**: stdout carries results, stderr carries progress, prompts and errors.

| Mode          | When                                                                                                                            | What it looks like                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **pretty**    | the stream is a TTY, `NO_COLOR` is unset or empty, no `--no-color`, `TERM` is not `dumb`                                        | symbols, colour, alignment, spinners on stderr, one blank line before the first line of output                                        |
| **plain**     | `NO_COLOR` is non-empty, or `--no-color`, or the stream is not a TTY, or `TERM=dumb`, in each case unless forced colour applies | words instead of symbols (table §1) in a fixed 6-character column, no ANSI, no spinner, no leading blank line, nothing truncated (§8) |
| **json**      | `--json`                                                                                                                        | one JSON object on stdout and nothing on stderr. No prompts, no spinners, no ANSI ever                                                |
| forced colour | `FORCE_COLOR` set and not `0`, with no `NO_COLOR` or `--no-color`, and the stream is not a TTY or `TERM=dumb`                   | pretty on a non-TTY (CI log viewers that render ANSI) or a dumb terminal, but no spinner animation                                    |

Precedence: `--json` > `--no-color` > `NO_COLOR` > `FORCE_COLOR` > TTY detection.

**One exception to "nothing on stderr":** an address a person must open in a browser, such as `pair --mcp --oauth`'s sign-in page (`ui.browse`), goes to stderr alone on one line in `--json`, so a script can read it (`design/specs/cli-pair.md` §9.8.5). Nothing else does, and the JSON object never holds it. In the other modes it prints on stderr at indent 2 under its lead line, the address whole on a line of its own; an interactive run opens it with the system's opener first (`kit/browser.ts`: `open`, `xdg-open` or `rundll32 url.dll,FileProtocolHandler`, an argument array and no shell, http and https only), and a failed opener isn't an error.

The style guide's sample in all three modes (this is the snapshot fixture):

```
# pretty (shown without ANSI)

✓ Published shop@2.4.1  3 actions · 2 events
✓ 2 rules use shop · all compatible
! refund_order.input.reason is any · accepts any value for now

┃ Next  npx koopla dev
```

```
# plain (NO_COLOR, --no-color, piped)
ok    Published shop@2.4.1  3 actions, 2 events
ok    2 rules use shop, all compatible
warn  refund_order.input.reason is any, accepts any value for now

next  npx koopla dev
```

```json
{
  "ok": true,
  "app": "shop",
  "version": "2.4.1",
  "published": { "actions": 3, "events": 2 },
  "rules": { "using": 2, "compatible": 2 },
  "warnings": [
    {
      "code": "W-SCHEMA-ANY",
      "at": "/actions/refund_order/input/properties/reason",
      "message": "refund_order.input.reason is any, accepts any value for now"
    }
  ],
  "next": ["koopla dev"]
}
```

JSON rules:

- One object, indented by 2 spaces, ending in a newline. Field names are snake_case and stable. Adding a field is not breaking, but renaming or removing one is.
- `ok` comes first and is always present. `warnings` (array) and `next` (array of commands without the `npx` runner) are always present. `ok` is `false` exactly when the exit code is not 0, and then an `error` object is present (§5).
- Document locations use `at` (an RFC 6901 pointer), the same as the spec's `Problem`. The artboard's sample shows `"path": "refund_order.input.reason"`. That is a deviation, chosen so CLI and spec output can be read the same way. The dotted path appears only in `message`.
- Values are raw (JSON-escaped, never sanitised or truncated). File paths are relative to the current directory. Secrets (tokens) are never printed in any mode.

### 4.1 Output formats: `--format github`

A command can declare **formats** besides `text`, the default ([ADR-0021 §7](../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#7---format-github)). Only `koopla test` does, with `github`. The router adds `--format <text|github>` to that command and no other, so another command gets `E-UNKNOWN-FLAG` and only its help lists the flag. `--format xml` is `E-BAD-ARGUMENT` (`test has no format "xml"`), and so is `--format github` with `--json`: one machine format per run.

`github` changes nothing in the mode table above: the job log reads like a terminal (plain, or pretty under `FORCE_COLOR`). It adds GitHub Actions workflow commands on stdout:

```text
::stop-commands::<token>
…the run, as in text…
::<token>::
::error file=apps/budget/koopla.json,line=21,col=9,title=add_row input.amount breaks 1 rule::number → string%0ARule invoice-to-budget …
::error title=E-RULES-INCOMPATIBLE::4 breaking changes · 2 rules would break on hub.local%0Ahttps://koopla.dev/docs/errors/rules-incompatible
```

- **Untrusted text stays data.** The token comes from `Host.randomToken()` (`crypto.randomUUID()`), so nothing the run prints, such as a field named `::error::x`, is read as a command. The stop command goes first, before any other line.
- **Annotations** come from `ui.annotate({ level, location?, title, message })`, collected and written once at the end, after the resume command. A thrown error, and a failed check's failure, add one with the code as its title and no file, which GitHub shows on the run's summary page.
- **Escaping:** in a message `%`, CR and LF become `%25`, `%0D` and `%0A`; a property (`file`, `title`) also escapes `:` and `,` as `%3A` and `%2C`. The message is plain text with glyphs: `→` and `·` stay, colour never appears, and control characters show as `\x..` as everywhere else (§8). Each item of `message` is one line.
- In `--json`, `ui.annotate` does nothing: the command's result carries the same facts, such as each finding's `location`.

## 5. Errors (what happened, why, what to try, code and docs)

Errors go to **stderr**. The layout is the help artboard's, exactly:

```

  ✕ Can't reach a hub at http://localhost:7400
    Nothing is listening on port 7400.

    Try
    · start one: docker run -p 127.0.0.1:7400:7400 koopla/hub
    · or use another hub: koopla pair --hub https://hub.acme.internal

  E-HUB-UNREACHABLE · koopla.dev/docs/errors/hub-unreachable
```

| Part                             | Indent | Style                                                                |
| -------------------------------- | ------ | -------------------------------------------------------------------- |
| `✕` + what happened              | 2      | red `✕`, headline bold                                               |
| why (the likely cause, optional) | 4      | bright black                                                         |
| `Try` heading                    | 4      | bold, with one blank line before it                                  |
| each try item                    | 4      | bright black `·`, label in default fg ending with `:`, command green |
| footer: code · docs              | 2      | bright black, with one blank line before it                          |

Facts under the why, such as manifest problems, are `·` items at indent 4 with one blank line before them. Facts in groups, such as each broken rule and its problems (spec `cli-pair` §3), give each group a title at indent 4 and its items as `·` items under it, with one blank line before each group. In plain mode a group's title is a `- ` record and its items are indented 2 more.

Plain (one record per line, so `grep error` finds it):

```
error Can't reach a hub at http://localhost:7400
      why: Nothing is listening on port 7400.
      try: start one: docker run -p 127.0.0.1:7400:7400 koopla/hub
      try: or use another hub: koopla pair --hub https://hub.acme.internal
      code: E-HUB-UNREACHABLE  docs: https://koopla.dev/docs/errors/hub-unreachable
```

JSON (stdout, stderr stays silent):

```json
{
  "ok": false,
  "error": {
    "code": "E-HUB-UNREACHABLE",
    "message": "Can't reach a hub at http://localhost:7400",
    "why": "Nothing is listening on port 7400.",
    "try": [
      {
        "label": "start one",
        "command": "docker run -p 127.0.0.1:7400:7400 koopla/hub"
      },
      {
        "label": "or use another hub",
        "command": "koopla pair --hub https://hub.acme.internal"
      }
    ],
    "docs": "https://koopla.dev/docs/errors/hub-unreachable"
  },
  "warnings": [],
  "next": []
}
```

Codes:

- Errors are `E-` and warnings `W-`, then UPPER-KEBAB (`E-HUB-UNREACHABLE`, `W-SCHEMA-ANY`). The docs slug is the code without its prefix, lower-cased: `koopla.dev/docs/errors/hub-unreachable`. Codes are never reused or renamed. The list is closed and lives in one registry in the kit.
- They build on the spec's problem codes without renaming them. A manifest that fails the checker is one error (e.g. `E-MANIFEST-INVALID`), and its JSON carries `problems: [{ code: "unresolved_ref", at, message }]` exactly as `@koopla/spec/validate` returns them. Pretty and plain list each problem as a try-style item: `· /actions/refund/input  $ref names nothing in this manifest`.
- In pretty mode links to Koopla's own sites (`koopla.dev`, `github.com/koopla-dev`) show without `https://`, as on the artboard. Plain and JSON use the full URL. Other URLs, such as a hub's, keep their scheme.

Did-you-mean (usage errors) follows the artboard:

```

  ✕ Unknown command "rule apply"
    Did you mean koopla rules apply?

  E-UNKNOWN-COMMAND · koopla.dev/docs/errors/unknown-command
```

- Show at most one suggestion, and only when it is close (edit distance ≤ 2, or a singular/plural match). If nothing is close: `Run koopla --help to see every command.` Never dump usage.
- **Deviation:** the artboard shows no footer on this error. The issue requires a code and docs link on every error, so the footer is always there.

Exit codes:

| Code | Meaning               | Examples                                                                                               |
| ---- | --------------------- | ------------------------------------------------------------------------------------------------------ |
| 0    | ok, warnings included |                                                                                                        |
| 1    | a check failed        | breaking contract (`koopla test`), invalid manifest, rule mapping mismatch                             |
| 2    | usage                 | unknown command or flag, missing argument, a question with no TTY and no `--yes` (`E-NEEDS-ANSWER`)    |
| 3    | hub unreachable       | connection refused, DNS, TLS handshake, connect timeout. A hub that answers with an error is **not** 3 |
| 130  | cancelled with Ctrl-C |                                                                                                        |

Every other runtime failure (a file can't be written, the hub refused the token) also exits 1. The style guide names only four codes; [ADR-0006 §5](../docs/adr/0006-cli-structure-output-kit-and-errors.md#5-errors-error-codes-and-exit-codes) confirms the rest exit 1 and adds 143 for SIGTERM.

## 6. Spinners and progress

- Frames `⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏` at 90 ms each (the artboard's tick), glyph green, then the label in default fg with no `...` (`⠹ Looking for a hub`). One line, on **stderr**, cursor hidden while it spins.
- When the step ends, the spinner line is cleared and replaced by its result line: `✓ …` on stdout, or the error block on stderr. A spinner never leaves a trace in scrollback or logs.
- Show the spinner only after 100 ms, so fast steps don't flash.
- No spinner when stderr isn't a TTY, with `--json`, with `TERM=dumb`, or with forced colour on a non-TTY. The step's result line still prints, so logs show every step without frames. A long wait can give the step a `still` aside, printed once in bright black on stderr where no spinner shows (`Waiting for the sign-in at auth.acme.internal, for up to 10 minutes`), and never as a countdown.
- A label may end with a bright black detail after two spaces: `⠋ Waiting for you to sign in at auth.acme.internal  Ctrl-C stops waiting`.
- Retries are progress lines on stderr: `↻ Can't reach the hub, trying again in 2s (2 of 5)`. In plain: `retry Can't reach the hub, trying again in 2s (2 of 5)`.
- On exit or a signal (SIGINT, SIGTERM) the kit always clears the transient line and shows the cursor again. Ctrl-C prints nothing more and exits 130. The one exception is a wait whose work goes on without the CLI, as `pair --mcp`'s sign-in does at the hub: it prints one bright black aside on stderr saying so (`Stopped waiting. A sign-in finished in the next 10 minutes still pairs mailer.`), then exits 130.
- No information appears only in the animation. Screen-reader users can set `NO_COLOR=1` to get plain words with no glyph names read aloud; the docs should say so.

## 7. Prompts

- Prompts appear **only when stdin and stderr are both TTYs**, without `--json` and without `--yes`. They are written to stderr.
- `--yes` answers every confirmation with yes and every other question with its default. A question with no default needs its flag (`--hub`, `--code`).
- With no TTY (or with `--json`), a question that no flag answers is **never** given a silent default. It fails with `E-NEEDS-ANSWER`, exit 2, and the try items name the flag and `--yes`. CI runs stay predictable.
- An answered prompt that doesn't fit on one line keeps the question and its hint whole on the first line and puts the answer on its own line at indent 2, wrapped as in §8, so a long hint or address is never cut. The `✕` line under an invalid answer keeps its advice: it wraps instead of dropping it.
- Layout: `› Question (hint)`. Green `›`, question in default fg, hint in bright black (`(Y/n)`, `(found one running on localhost:7400)`). After the answer, the line is rewritten in place with the answer after the hint: yes/no in green, URLs and paths in blue, codes and identifiers in bold. Multi-select ends as `› 3 of 4 selected ✓`. Under `--yes`, a multi-select that leaves an item unchosen prints its list once, without the key line, before that summary, so nothing is left out unseen.
- Confirm prompts: the capital letter is the default (`Y/n`, `y/N`). Anything that changes a hub defaults to No (`Apply to hub.local? (y/N)`).
- Keys: Enter accepts (the default if nothing was typed). Multi-select uses ↑/↓ (and j/k), space to toggle, `a` for all, and Enter, with the hint line `space to toggle · a for all · enter to confirm` in bright black. Ctrl-C cancels (§6). No prompt has a time limit.
- Text input echoes as typed. Secret input (`ui.secret`, such as `pair --mcp`'s "Bearer token") echoes nothing as it's typed or pasted, not even its length, and has no default. Its answered line ends with `entered` in bright black, never the value, and an empty answer leaves it bare. It is asked only where `ui.unaskable()` says it can be: no flag answers it as a value, since arguments show up in `ps`, shell history and CI logs, so the command takes the secret from a pipe instead (`--bearer-stdin`, read with `ctx.readStdin`) or words what to do (ADR-0030 §8).

## 8. Long and odd data

- **Width:** lay out for 80 columns. In a TTY use the terminal width, capped at 100 so lines don't sprawl. Below 80 nothing reflows into a narrower design; the rules below still apply.
- **Never cut in the middle:** paths, ids, URLs, versions, codes and commands are atomic. When a pretty line is too wide, drop whole detail items from the end and add `…` (`3 actions · 2 events …`). Details someone needs in order to act are never dropped: a line that finishes its sentence with them (pair's `token saved to .env.local as KOOPLA_TOKEN · already in .gitignore`) and the advice under an invalid answer wrap instead. If it is still too wide, wrap at a space with a hanging indent under the subject, keeping the spaces where it doesn't break. A single atomic token wider than the line starts a line of its own at the hanging indent and is printed whole, left to the terminal's soft wrap (snapshots show that wrap at column 80). Subjects are never truncated. A section row whose columns leave no room for a word of its last cell wraps as a whole instead, at its spaces with the column padding counted as spaces, and continues under its first cell, so no word of it is left to the soft wrap (`specs/cli-test.md` §9).
- **Plain and JSON never truncate or wrap.** Logs must be complete and one record must stay one line.
- **Aligned columns** (help, plans, init lists, test results): pad the name column to the longest name in the block plus 2 or more spaces. Cap it at 32 characters. A longer name keeps a 2-space gap on its own row instead of pushing the whole block right.
- **Display width:** measure in terminal cells, not code units. CJK and emoji take 2 cells, and combining marks take 0.
- **Untrusted text** (app, rule and field names, hub messages, file contents): strip ANSI and OSC sequences and show C0/C1 control characters as `\x1b`-style escapes before printing in pretty or plain. A hub or manifest must never be able to move the cursor or recolour the terminal. Covered by a snapshot.
- **Empty or missing values** print `none` in bright black. Never leave a blank gap that misaligns a column.
- **Counts** are integers with no thousands separator, correctly pluralised (`1 action`, `2 actions`, `0 events`). **Durations:** `<0.1s`, then `0.3s` with one decimal under 60s, then `1m 12s`.
- **Commands to copy** are shell-quoted when needed (`npx koopla rules apply "my rules/"`). The runner prefix is `npx koopla` when launched through npx or `pnpm dlx`, and `koopla` otherwise. The kit decides this once, so every hint matches how the user ran it.
- **Long lists:** the kit never hides items silently. A command that caps a list prints `… and 36 more · add --all to list them`.
- **No UTF-8 locale** (`LANG`, `LC_ALL` and `LC_CTYPE` all without UTF-8, outside Windows Terminal): use plain words instead of glyphs. Colour still follows §4.

## 9. Blocks the kit owns

Each block below needs a pretty, plain and JSON snapshot, and each pretty one a NO_COLOR snapshot. Indents are as on the boards: column 0 for step results, the Next block and the closing hint; 2 for headers, section titles and the error head; 4 for section items and the error body.

1. **Header**: `  koopla 0.1.0 · wire your apps together`, with "koopla" bold and the rest bright black, then a blank line.
2. **Step**: spinner, then a result line (§3, §6).
3. **Result, warning and status lines**: `✓`, `✕`, `!`, `●`, `○` with subject and detail. The gap before the detail is two spaces when the text ends with its subject (`✓ Detected Next.js 15  app router`), or when the command asks for it. A warning whose fix isn't in its line gets a fix line under it, in default fg at indent 4 (plain: under the word column). Warnings under a result (`✓ Built 5 schemas`) sit at indent 2 and share one fix line. Several warnings of one kind (`W-MANIFEST-STALE`) sit at indent 0, one line each, and share one fix line too. In JSON every warning keeps its own fix. An **aside** is a line at indent 2 in default fg, or bright black when quiet (`Dry run · nothing written`).
4. **Section**: a bold title and aligned items (help groups, `Plan`, `Rules this would break`). Items may have several columns, each padded to its widest cell plus its own gap (`koopla test`'s parts use 4, 2 and 4), and a last cell that wraps. A row with no symbol leaves the symbol's width blank, so it continues the row above (a rule's second use). A `flush` section starts its title and rows at column 0 in plain, under the word column of the result lines around it. A line can carry a fix line under it, as a warning does (`✕ hub.local already has budget@3.1.0, and it's different`), and a closing hint can sit right under a line with no blank (`exit code 1 · koopla.dev/docs/contracts`).
5. **Plan items**: `+`, `~`, `-` and `!` with a name and detail, then a summary line in bright black (`1 to add · 2 to change · 1 to remove · 10 unchanged`). Facts about one item, such as a paused rule's problems, are dim `·` bullets 2 to the right of its row. **Changes** are plan items under a bold title at indent 2, right under it, with no summary: what another command would change, which nobody confirms here (`koopla test`'s "What koopla init would change"). Plain starts both at column 0.
6. **Key-value block**: as in pair, `scopes      actions:serve · events:publish` with keys in bright black, at indent 4 (plain: under the word column). A list value is joined by the separator (`, ` in plain). The status line over it may sit at indent 2 in pretty; in plain it starts at column 0 with its word.
7. **Next block**, on stdout, after one blank line. Single: `┃ Next  npx koopla dev`. Several:
   ```
   ┃ Next
   ┃ 1  Run a hub         docker run -p 127.0.0.1:7400:7400 koopla/hub
   ┃ 2  Pair this app     npx koopla pair
   ```
   Green `┃`, bold `Next`, bright black numbers, default fg labels, green commands. Steps the output already gave, such as an error's tries or a warning's fix line, are `said`: JSON's `next` lists them, with no block (`koopla test`'s `koopla init`). Every successful command ends with a Next block or a closing hint line (bright black, with green commands, such as `Docs koopla.dev/docs/quickstart · add --json for machine-readable output`).
8. **Error block** (§5) and **prompts** (§7).
9. **Help page**, on stdout, exit 0. `koopla` with no arguments prints it too:
   ```

     koopla 0.1.0 · wire your apps together

     Start
       init             Describe this app in koopla.json
       pair             Connect this app to a hub

     Rules
       rules apply      Apply rule files to the hub

     koopla <command> --help for options · koopla.dev/docs
   ```
   Groups are Start, Rules, Contracts and Hub, in that order. The group title is bold, the command name default fg at indent 4 in a 17-wide column, and the description bright black. **Only commands that exist are listed.** In P1 that is init, pair and rules apply, and empty groups are hidden. Per-command help (no artboard yet) uses the same parts: a header `koopla pair · Connect this app to a hub`, a bold `Usage` line, an aligned `Options` section, then `Docs koopla.dev/docs/cli/pair`.
10. **Global flags**, on every command: `--json`, `--yes`, `--no-color`, `--help`/`-h`, `--version`/`-v`. `--format` is not global: only a command that declares formats has it (§4.1).
11. **Log line** (`ui.logLine`), for a command that streams, on stdout: `koopla dev`'s log ([`cli-dev.md`](../design/specs/cli-dev.md) §13). Plain is `{word}{HH:MM:SS.mmm}  {subject}  {detail}  {event id}`, fields 2 spaces apart, detail parts joined by `, `, then each problem as `      problem: {at}: {message}`. Pretty is the symbol, the time as `HH:MM:SS` in bright black, the subject in default fg and the detail parts joined by `·`, bright black except after `✕`, `↻` and `!`, with no id; problems are `·` items at indent 4, and details drop from the end with `…` (§8). Start and stop lines have no time. In `--json` it prints nothing: the command writes **records** instead (`ui.record`), one JSON object per line on stdout, nothing on stderr, the last one ending the run ([ADR-0036 §11](../docs/adr/0036-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md#11-the-log-and-json-lines)).

## 10. Snapshot matrix (for the Engineer, tests first)

For every block in §9: pretty with ANSI (colour codes kept visible in the snapshot), pretty in a non-TTY (FORCE_COLOR), plain, NO_COLOR in a TTY, and json. Plus these odd-data fixtures: a 140-character path, an ANSI-injection app name (`shop\x1b[2J`), a CJK and emoji name, an empty description, 0, 1 and 2 counts, a 60-item list, width 60, width 80 and width 200, and Ctrl-C during a spinner and during a prompt. The style guide's three-audience sample (§4) and the two help-board errors (§5) are exact-text snapshots, used to compare against the artboard in design review.

## Canvas issues

Where this spec and the artboards disagree (C1 to C4) is listed under "Known issues in the canvas" in [`design/README.md`](../design/README.md).
