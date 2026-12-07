Run `koopla rules pull` after editing rules in the dashboard. A dashboard edit is a draft: it is saved on the hub and runs nothing. `rules pull` writes every draft into its rule file in the folder you apply, so you can review it, commit it and apply it like any change in git.

An edit changes only the lines that differ, so comments and key order stay. A new rule gets its own file. It changes nothing on the hub, never commits and never deletes a draft. The apply that lands a draft removes it. It needs the operator token in `KOOPLA_OPERATOR_TOKEN`, as [`koopla rules apply`](/docs/cli/rules-apply/) does.

## Examples

Pull every draft into `rules/`, then review, commit and apply:

```console
$ npx koopla rules pull
$ git diff rules/
$ git commit -am "Map the invoice lines"
$ npx koopla rules apply rules/
```

Pull into another folder, from a hub somewhere else:

```console
$ npx koopla rules pull config/rules/ --hub https://hub.example.com
```

## What it prints

```console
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
┃ 1  Review the changes     git diff rules/
┃ 2  Commit, then apply     npx koopla rules apply rules/

exit code 1 · koopla.dev/docs/errors/drafts-not-written
```

Each draft lands in one of three groups:

- **Written,** or `already in the file` when the file holds the draft already.
- **Not written:** writing it would lose something, so the file is left alone. The file changed since the rule the hub runs, it is missing, it already exists for a new rule, it can't be read or written, two drafts write it, or the draft's file is outside the folder. See [`E-DRAFTS-NOT-WRITTEN`](/docs/errors/drafts-not-written/).
- **Out of date:** git changed or removed the rule after the draft was saved, or now has a rule with the new draft's id. Settle it in the dashboard. See [`W-DRAFT-STALE`](/docs/errors/draft-stale/).

With no drafts on the hub:

```console
✓ No drafts on hub.local · nothing to write

Drafts are rule edits saved in the dashboard: http://localhost:7400/rules
```

### Exit codes

- **0:** every draft was written or already there, or there were none. Out-of-date drafts don't change it.
- **1:** at least one draft wasn't written ([`E-DRAFTS-NOT-WRITTEN`](/docs/errors/drafts-not-written/)). The others were still written. Also for a missing or refused operator token.
- **2:** the folder doesn't exist, is a file, or is outside this repository ([`E-BAD-ARGUMENT`](/docs/errors/bad-argument/)).
- **3:** the hub can't be reached ([`E-HUB-UNREACHABLE`](/docs/errors/hub-unreachable/)).

### JSON

With `--json`, `counts` has `written`, `already`, `not_written` and `stale`. Each draft has its `rule`, `source`, `kind` (`edit` or `new`), `outcome` (`written`, `already`, `not_written` or `stale`) and, when it wasn't written, a `reason` such as `file_differs` or `outside_folder`. A run with drafts not written has `ok: false` and the `error`:

```json
{
  "ok": false,
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "folder": "rules",
  "counts": { "written": 2, "already": 0, "not_written": 2, "stale": 1 },
  "drafts": [
    {
      "rule": "notes-to-crm",
      "source": "rules/notes-to-crm.yaml",
      "kind": "edit",
      "outcome": "not_written",
      "reason": "file_differs",
      "file_changes": [{ "at": "/retry/attempts", "before": 3, "after": 5 }],
      "saved_at": "2026-12-06T14:20:00.000Z"
    }
  ],
  "error": {
    "code": "E-DRAFTS-NOT-WRITTEN",
    "message": "2 drafts weren't written into rules/",
    "why": "Their files changed since the rules hub.local runs, or they belong outside rules/. The others were written.",
    "try": [
      {
        "label": "merge the draft in by hand from the dashboard",
        "command": "http://localhost:7400/rules?rule=notes-to-crm&version=draft&tab=yaml",
        "rule": "notes-to-crm"
      }
    ],
    "docs": "https://koopla.dev/docs/errors/drafts-not-written"
  },
  "warnings": [],
  "next": ["git diff rules/", "koopla rules apply rules/"]
}
```
