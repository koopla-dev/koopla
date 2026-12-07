# CLI: `koopla rules pull`, every state (BORG-484)

`koopla rules pull` has no artboard. This spec is its target: the session, how each draft's outcome is worded (written, already there, conflict, outside the folder, out of date), nothing to pull, the errors, the exit codes, the JSON, help, and the dashboard's export steps that now offer it. It follows [`cli/OUTPUT.md`](../../cli/OUTPUT.md) and reuses the shapes and words of [`cli-rules.md`](cli-rules.md), so it reads like `rules apply`. [ADR-0026 §3](../../docs/adr/0026-rules-page-drafts-preview-and-read-model.md#3-getting-a-draft-into-git) fixes the contract, and [ADR-0017 §2](../../docs/adr/0017-koopla-rules-apply-rollback-audit-and-last-ran.md#2-the-hub-and-the-operator-token) how the hub and the operator token are found.

Samples are pretty mode shown without ANSI. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue URLs. Every sample fits 80 columns, except where a URL is printed whole (OUTPUT.md §8). Sample data is made up.

**No new glyph, colour or kit block.** Every line below is a result line with rows under it (as `rules apply`'s applied block), `·` bullets under a row (as a paused rule's problems, `cli-rules.md` §2.6), a fix line, a Next block or a closing hint.

---

## 1. The session

Five drafts, one of each outcome:

```text
$ npx koopla rules pull

✓ Found 5 drafts on hub.local  newest saved 10 minutes ago

✓ Wrote 2 drafts into rules/ · comments and key order kept
  ✓ invoice-on-order   rules/invoice-on-order.yaml · adds map.lines · +1 more
  ✓ notify-on-refund   rules/notify-on-refund.yaml · new rule

✕ 2 drafts not written
  ✕ notes-to-crm       rules/notes-to-crm.yaml
    · the file isn't what hub.local runs: retry.attempts 3 → 5
    · merge the draft in by hand from the dashboard:
      http://localhost:7400/rules?rule=notes-to-crm&version=draft&tab=yaml
  ✕ sync-contacts      config/rules/sync-contacts.yaml
    · it's outside rules/, so rules apply rules/ wouldn't read it
    · pull the folder you apply: npx koopla rules pull config/rules/

! 1 draft is out of date, so it wasn't written
  ! old-digest         removed in git after it was saved
    Keep or discard it: http://localhost:7400/rules?filter=drafts

┃ Next
┃ 1  Review the changes    git diff rules/
┃ 2  Commit, then apply    npx koopla rules apply rules/

exit code 1 · koopla.dev/docs/errors/drafts-not-written
```

Line by line:

- **No header,** as `rules apply`: the command names the job.
- **Nothing is asked,** and there is no `--dry-run`. It changes no hub, it writes only files whose content is the rule the draft was edited from (so it never overwrites work that isn't on the hub), it never commits, and `git diff` shows every change before anything else happens. `--yes` is accepted, as everywhere, and changes nothing.
- **The find line:** spinner `Finding drafts`, then `✓ Found 5 drafts on hub.local`, the count bold, `on hub.local` default fg, joined by one space. Detail, dim: `newest saved 10 minutes ago`, in `cli-rules.md` §2.3's relative words. `1 draft`. It covers both reads, `GET /api/v1/rule-drafts` and `GET /api/v1/rules`.
- **Three groups,** always in this order, each left out when empty: written, not written, out of date. One blank line between groups. Rows sort by rule id inside a group.
- **A row** is at indent 2: the symbol, the rule id padded to the longest id in the whole run plus 3 (capped at 32, OUTPUT.md §8), then its detail. The id is default fg, not bold, as in `rules apply`'s result rows. The file is the first detail item and is never dropped: a narrow line drops whole items from the end and wraps if it still doesn't fit (§8).
- **The Next block** shows when at least one draft was written or is already in its file, whatever else happened: those files are real, and the next steps are the same. The folder is the one pulled, quoted when needed. JSON's `next` is `["git diff rules/", "koopla rules apply rules/"]`.
- **The closing line** shows only when the run fails, dim, as `koopla test`'s (`cli-test.md` §1.6): `exit code 1 · koopla.dev/docs/errors/drafts-not-written`. The failure is returned with `failed(result, …)` (§6), so pretty and plain print no error block: the "not written" group says it.

## 2. Written

`✓ Wrote 2 drafts into rules/`: green `✓`, `2 drafts` bold, `into rules/` dim. Then `· comments and key order kept`, dim, only when at least one written draft was an edit. New files have no comments to keep.

| Draft                                       | Row detail, dim                                                |
| ------------------------------------------- | -------------------------------------------------------------- |
| an edit                                     | `rules/invoice-on-order.yaml · adds map.lines · +1 more`       |
| a new rule                                  | `rules/notify-on-refund.yaml · new rule`                       |
| already in its file (an edit or a new rule) | `rules/notes-to-crm.yaml · already in the file`                |
| an edit that changes nothing in the file    | not possible: the hub refuses such a draft (`draft_unchanged`) |

- **The change** is `cli-rules.md` §2.2's words, the same function, between the active rule's `definition` and the draft's: the first change, then `+N more`. `rules apply` will print the same line for this rule, so the two read as one story. A file can't move here (an edit keeps its `source`), so "moved" never shows.
- **Already in the file:** the file's document already equals the draft, because an earlier pull wrote it and it hasn't been applied yet. It counts as done, so running `rules pull` twice is safe. The result line then reads `✓ Wrote 1 draft into rules/ · 1 already there · comments and key order kept`. With nothing new: `✓ Nothing new to write · rules/ already has these 2 drafts`, and the rows follow.
- **What is written:** an edit changes only the paths that differ, through `yaml`'s document API (ADR-0026 §3), keeping comments, key order, quoting style, line endings and the final newline, so `git diff` shows only the changed map entries. A new rule's file is `yaml`'s `stringify` of the definition, YAML 1.2, as the dashboard's Download writes it, and its folders are created. Each file is written to a temporary file beside it, then renamed, so a file is never half-written.

## 3. Not written: a conflict or outside the folder

`✕ 2 drafts not written`: red `✕`, `2 drafts` bold, `not written` default fg. `1 draft not written`. Each row has the symbol, the id, then the file in default fg, not dim: it is what the person opens. Under it, two `·` bullets at indent 4 in default fg: why, then what to do. Nothing here is dim, because all of it is needed to act.

| Case                                           | Why                                                                                  | What to do                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| an edit, the file differs from the active rule | `the file isn't what hub.local runs: retry.attempts 3 → 5`, then `· +1 more` if more | `merge the draft in by hand from the dashboard:` and its URL     |
| an edit, the file isn't there                  | `the file isn't there any more`                                                      | the same                                                         |
| a new rule, the file exists                    | `the file already exists`                                                            | the same                                                         |
| the file can't be read                         | `the file isn't valid YAML at 7:9` (`JSON` for `.json`)                              | the same                                                         |
| the file holds several documents               | `the file holds 2 rules`                                                             | the same                                                         |
| two drafts name one file                       | `2 drafts write this file`, on both rows                                             | the same, each with its own URL                                  |
| the file can't be written                      | `the file can't be written: permission denied`, the system's reason in plain words   | the same                                                         |
| `source` outside the folder                    | `it's outside rules/, so rules apply rules/ wouldn't read it`                        | `pull the folder you apply: npx koopla rules pull config/rules/` |
| `source` leaves the repository                 | `its path leads outside this repository`                                             | `save it again in the dashboard with a path under rules/`        |

- **"Isn't what hub.local runs"** compares the file's document with the active rule's `definition`, never digests (ADR-0026 §3). The words are §2.2's, from the hub's version to the file's, so `retry.attempts 3 → 5` reads "the hub runs 3, your file has 5". That is the usual cause: the file was edited, or committed but not applied, or the hub was rolled back. Comments and formatting never cause a conflict: only the document counts.
- **Why "merge by hand" is the one fix.** The file and the draft each hold a change the other lacks. Writing the draft would drop the file's change, and applying the file first would only make the draft out of date (§4). The dashboard's Draft YAML tab has Copy YAML (`dashboard-rules.md` §7). The URL is the hub's own address, `?rule={id}&version=draft&tab=yaml`, as the Deploy panel's draft rows link (`dashboard-rules.md` §2.1). A URL is atomic, so it takes its own line at indent 6 when it doesn't fit (OUTPUT.md §8).
- **Outside the folder** means the resolved path, after following symlinks, isn't inside the folder argument. The usual cause is pulling the wrong folder: the rules were applied from `config/rules/`, and `source` keeps the path apply sent. The command names the deepest folder that holds every outside draft's file. When that is the repository root, the bullet is `pull the folder you apply, with: npx koopla rules pull <folder>`.
- **The repository** is the git root, or the current folder outside git, as `rules apply` resolves `source` (ADR-0017 §3). The hub already refuses `..` and absolute paths (ADR-0026 §2); the CLI checks again with the same `RuleDraftRequest` pattern from `hub-api.schema.json`, so this row appears only for an old or foreign hub.
- **Other drafts are still written.** A conflict skips its own file only (ADR-0026 §3). Nothing is deleted, on disk or on the hub.

## 4. Out of date: `W-DRAFT-STALE`

`! 1 draft is out of date, so it wasn't written`, yellow `!`. `! 2 drafts are out of date, so they weren't written`. Rows at indent 2: yellow `!`, the id, then why, dim. One fix line under the last row, in default fg at indent 4: `Keep or discard it: http://localhost:7400/rules?filter=drafts` (`them` for several). The dashboard's Drafts filter is where "Keep my version" and "Discard draft" are.

| Draft is stale because (ADR-0026 §2)           | Row detail                          |
| ---------------------------------------------- | ----------------------------------- |
| an edit, and the rule changed in git           | `changed in git after it was saved` |
| an edit, and the rule was removed in git       | `removed in git after it was saved` |
| a new rule, and git now has a rule with its id | `git now has a rule with this id`   |

- The CLI tells the three apart from the active set it already read: no rule with that id, or one whose digest isn't `base`. The words are the draft bar's (`dashboard-rules.md` §4.2).
- **Out of date never fails the run.** It is the dashboard's to settle, and a draft can wait there. The file isn't touched.
- **JSON:** one warning per draft: `{ "code": "W-DRAFT-STALE", "message": "old-digest is out of date: removed in git after it was saved. Keep or discard it in the dashboard.", "rule": "old-digest", "url": "http://localhost:7400/rules?rule=old-digest&version=draft" }`.
- **Catalogue summary:** `A draft was saved from a rule that has changed since, so rules pull left it in the dashboard.`

## 5. Nothing to pull

**No drafts:**

```text
$ npx koopla rules pull

✓ No drafts on hub.local · nothing to write

Drafts are rule edits saved in the dashboard: http://localhost:7400/rules
```

`No drafts` bold, the rest dim. The closing hint says where drafts come from, with the hub's Rules page. Exit 0.

**Only out-of-date drafts:** the find line, then §4's group, then the closing hint `Docs koopla.dev/docs/cli/rules-pull · add --json for machine-readable output`. No Next block, since nothing is in `rules/` to commit. Exit 0.

**Every draft already in its file:** §2's `✓ Nothing new to write` with its rows, then the Next block. Exit 0.

## 6. Exit codes

| Exit | When                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Every draft that isn't out of date was written or was already in its file. Out-of-date drafts (`W-DRAFT-STALE`) and no drafts at all are 0 too |
| 1    | `E-DRAFTS-NOT-WRITTEN`: at least one conflict or file outside the folder (§3). The other drafts were still written                             |
| 1    | `E-OPERATOR-TOKEN-MISSING`, `E-OPERATOR-TOKEN-INVALID`, `E-NOT-A-HUB`, `E-HUB-ERROR` (§7)                                                      |
| 2    | `E-BAD-ARGUMENT`: the folder isn't a folder, or is outside the repository (§7). `E-UNKNOWN-FLAG`                                               |
| 3    | `E-HUB-UNREACHABLE`                                                                                                                            |
| 130  | Ctrl-C. Each file is renamed into place whole, so every file is either as it was or written. Running it again is safe (§2)                     |

**`E-DRAFTS-NOT-WRITTEN`** is a new code, exit 1, returned with `failed(result, failure)` as `koopla test` returns its failure (ADR-0021 §5): the run finished and its result is complete, so pretty and plain print no error block (§1). `--json` carries the `error`:

- message: `2 drafts weren't written into rules/`, `1 draft wasn't …`
- why: `Their files changed since the rules hub.local runs, or they belong outside rules/. The others were written.` (only the parts that happened: `Its file changed …` for one conflict, `It belongs outside rules/.` for one outside)
- try: the bullets of §3, one per draft, with `rule` added: `{ "label": "merge the draft in by hand from the dashboard", "command": "http://…", "rule": "notes-to-crm" }`
- Catalogue summary: `A draft couldn't be written into its rule file: the file changed, or it's outside the folder.`

## 7. Errors

Every error has the layout of OUTPUT.md §5 and prints before anything is written. They are `rules apply`'s (`cli-rules.md` §9), with `koopla rules pull rules/` in place of `koopla rules apply rules/` in every try.

| Code                       | Headline                                                  | Why                                                                                                         | Try                                                                             |
| -------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `E-OPERATOR-TOKEN-MISSING` | `No operator token`                                       | `Only the operator can read a hub's drafts. Set KOOPLA_OPERATOR_TOKEN in the environment or in .env.local.` | as `rules apply`                                                                |
| `E-OPERATOR-TOKEN-INVALID` | as `rules apply`, both forms                              | as `rules apply`                                                                                            | as `rules apply`                                                                |
| `E-BAD-ARGUMENT`           | `rule/ isn't a folder`                                    | `Nothing is there. rules pull writes into the folder you apply.`                                            | `· pull into your rules folder: koopla rules pull rules/`, when `rules/` exists |
| `E-BAD-ARGUMENT`           | `rules/one.yaml is a file, and rules pull takes a folder` | `Drafts go into the folder you apply, each to its own file.`                                                | `· pull into its folder: koopla rules pull rules/`                              |
| `E-BAD-ARGUMENT`           | `../other/ is outside this repository`                    | `rules pull writes only inside the repository it runs in.`                                                  | `· run it in that repository's folder`                                          |
| `E-HUB-UNREACHABLE`        | `Can't reach a hub at http://localhost:7400`              | pair's whys and sources (`cli-pair.md` §2.2)                                                                | pair's, with `koopla rules pull rules/ --hub …`                                 |
| `E-NOT-A-HUB`              | pair's                                                    | pair's                                                                                                      | pair's, with this command                                                       |
| `E-HUB-ERROR`              | `hub.local couldn't list its drafts`                      | the problem's `detail`, cleaned, then `(<problem code>)`                                                    | `· run it again: koopla rules pull rules/`                                      |

- **A missing folder is an error, not created.** It is how a typo shows, as in `rules apply`. A new rule's subfolders inside an existing folder are created (§2).
- **`W-PLAIN-HTTP`** prints first, before the find step, as in `rollback` (`cli-rules.md` §3.2). `W-RULES-UNCOMMITTED` doesn't apply: uncommitted changes are exactly what §3's check protects.
- **No token value ever prints,** in any mode.

## 8. Long and odd data

- **Plain mode** uses words in the 6-character column: `ok`, `fail`, `warn`, `->` for `→`, `, ` between details. Rows start at column 0 under the word column. Bullets sit under the word column, at the kit's row-note indent, and the URL stays on the bullet's line (plain never wraps):

  ```text
  ok    Found 5 drafts on hub.local  newest saved 10 minutes ago
  ok    Wrote 2 drafts into rules/, comments and key order kept
  ok    invoice-on-order   rules/invoice-on-order.yaml, adds map.lines, +1 more
  ok    notify-on-refund   rules/notify-on-refund.yaml, new rule
  fail  2 drafts not written
  fail  notes-to-crm       rules/notes-to-crm.yaml
        - the file isn't what hub.local runs: retry.attempts 3 -> 5
        - merge the draft in by hand from the dashboard: http://localhost:7400/rules?rule=notes-to-crm&version=draft&tab=yaml
  fail  sync-contacts      config/rules/sync-contacts.yaml
        - it's outside rules/, so rules apply rules/ wouldn't read it
        - pull the folder you apply: npx koopla rules pull config/rules/
  warn  1 draft is out of date, so it wasn't written
  warn  old-digest         removed in git after it was saved
        Keep or discard it: http://localhost:7400/rules?filter=drafts

  next  1  Review the changes    git diff rules/
  next  2  Commit, then apply    npx koopla rules apply rules/
  exit code 1, koopla.dev/docs/errors/drafts-not-written
  ```

- **A wide row** drops whole detail items from the end with `…`: `+N more` first, then the change. The file is never dropped: when it doesn't fit after the id, the detail starts its own line at indent 4 (`rules-pull.long-path`). A long path in a "not written" row wraps the same way. The closing line keeps `koopla test`'s form in plain too: `exit code 1, koopla.dev/…`.
- **Long rule ids** (over 32) keep a 2-space gap on their own row (OUTPUT.md §8). Ids are subjects and never cut.
- **Untrusted text:** rule ids, `source`, `hub.name`, the parser's messages and the hub's messages are cleaned (OUTPUT.md §8). A draft's `source` with control characters is never written: `hub-api.schema.json`'s pattern allows them, so the CLI refuses them itself, as §3's "leaves the repository" row. ANSI sequences in it are stripped for display, as OUTPUT.md §8 says, so the row shows the cleaned path (`rules-pull.source-injection`).
- **Folders with spaces** are quoted in every command: `npx koopla rules pull "my rules/"`, and the Next block's `git diff "my rules/"`.
- **Many drafts:** every row prints, up to the hub's 1,000. A person reviews what was written, so nothing is capped.
- **A `.json` source** is written as JSON, 2-space indent, in the file's key order. JSON has no comments to keep, so the result line's `comments and key order kept` still holds.
- **Counts** pluralise: `1 draft`, `2 drafts`, `1 already there`.

## 9. JSON

```json
{
  "ok": false,
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "folder": "rules",
  "counts": { "written": 2, "already": 0, "not_written": 2, "stale": 1 },
  "drafts": [
    {
      "rule": "invoice-on-order",
      "source": "rules/invoice-on-order.yaml",
      "kind": "edit",
      "outcome": "written",
      "changes": [{ "at": "/map/lines", "after": "items.{ 'sku': sku }" }],
      "saved_at": "2026-12-07T10:02:11.000Z"
    },
    {
      "rule": "notes-to-crm",
      "source": "rules/notes-to-crm.yaml",
      "kind": "edit",
      "outcome": "not_written",
      "reason": "file_differs",
      "file_changes": [{ "at": "/retry/attempts", "before": 3, "after": 5 }],
      "saved_at": "2026-12-07T09:40:00.000Z"
    }
  ],
  "error": {
    "code": "E-DRAFTS-NOT-WRITTEN",
    "message": "…",
    "why": "…",
    "try": []
  },
  "warnings": [],
  "next": ["git diff rules/", "koopla rules apply rules/"]
}
```

- `kind`: `edit` or `new`. `outcome`: `written`, `already`, `not_written` or `stale`.
- `reason`, for `not_written`: `file_differs`, `file_missing`, `file_exists`, `file_unreadable`, `several_documents`, `same_file`, `unwritable`, `outside_folder`, `outside_repository`. For `stale`: `changed`, `removed`, `id_taken`.
- `changes` is the draft against the active rule (§2). `file_changes` is the file against the active rule, only for `file_differs` (§3). Both are `rules/diff.ts`'s `{ at, before, after }`.
- `file_unreadable` adds `line` and `column`.
- `ok` is `false` exactly when the exit code isn't 0 (OUTPUT.md §4).

## 10. Flags and help

| Flag          | What it does                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `[folder]`    | the folder drafts go into, `rules` by default: the one you pass to `rules apply`                   |
| `--hub <url>` | the hub, instead of `KOOPLA_HUB` or localhost. Invalid: pair's `E-BAD-ARGUMENT` (`cli-pair.md` §5) |

- **The help page** (OUTPUT.md §9.9) gains a row in Rules, after `rules rollback`: `rules pull       Write dashboard drafts into rule files`. The help board doesn't show it: see the README's known issues.
- **Per-command help:** `koopla rules pull · Write dashboard drafts into rule files`, usage `koopla rules pull [folder]`, `--hub <url>` described as `The hub to pull from, instead of KOOPLA_HUB or localhost`, then `Docs koopla.dev/docs/cli/rules-pull`.

## 11. The dashboard's export steps

`dashboard-rules.md` §7.3 left this change to BORG-484. The Draft version's export steps become:

1. "Run `npx koopla rules pull` in your repository. It writes every draft into its file and keeps the file's comments." The command has its own copy button, named "Copy pull command". When the draft's `source` isn't under `rules/`, the command names its folder: `npx koopla rules pull config/rules`.
2. "Or copy or download this draft, and replace `rules/invoice-on-order.yaml` in your repository with it." A new rule: "Or copy or download this draft, and save it as `rules/invoice-on-order.yaml` in your repository." The `.json` note stays.
3. "Commit, then run `npx koopla rules apply`. The apply deploys it and clears this draft." Unchanged, with "Copy command".

The warning under an edit's steps becomes: "Copying or downloading replaces the file, so its comments are lost. `rules pull` keeps them." in `status.warning`, as before.

Same type, spacing and colours as today. The two copy buttons have different names, so a screen reader tells them apart.

## 12. Snapshots for the build

Each state gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/rules-pull.<state>.<mode>.txt`. The Designer reviews the pretty ones against this spec:

`session` (§1), `written-edit`, `written-new`, `written-several-changes` (`+N more`), `already`, `nothing-new`, `no-drafts`, `stale-only`, each stale reason, each "not written" reason of §3, `outside-root-folder` (§3's `<folder>` bullet), `dirty-file-comments-only` (a file whose comments differ but whose document matches is written, with its comments kept), `json-source`, `long-id`, `long-path`, `folder-with-spaces`, `hub-name-injection`, `source-injection`, `plain-http`, and one per error of §7.

Besides snapshots, a test pulls an edit into a file with comments, blank lines and a custom key order, and checks the file byte for byte: only the changed entries differ. A command test then runs `rules apply` against the rules hub and sees the draft gone, the issue's "Done when".
