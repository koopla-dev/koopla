---
title: Some drafts weren't written
---

## Why it happens

`koopla rules pull` writes each dashboard draft into its rule file only when that can't lose anything. For at least one draft it couldn't, so it left the file alone. The other drafts were still written. The run prints each one under `✕ … not written` with the reason, and exits 1.

The reasons:

- **The file isn't what the hub runs.** Someone changed it in git since the last apply, so writing the draft would drop their change.
- **The file isn't there any more**, for an edit, or **already exists**, for a new rule.
- **The file can't be read** as one rule: it isn't valid YAML or JSON, or it holds several rules.
- **Two drafts write the same file.**
- **The file can't be written**, for example permission denied.
- **It's outside the folder** you pulled into, so `rules apply` with that folder wouldn't read it. Or its path leads outside the repository.

## What to try

For a file that changed, merge by hand. Open the link the CLI prints, which is the draft's YAML in the dashboard, copy it and combine it with the file:

```console
    · merge the draft in by hand from the dashboard:
      http://localhost:7400/rules?rule=notes-to-crm&version=draft&tab=yaml
```

For a draft outside the folder, pull the folder you apply:

```console
$ npx koopla rules pull config/rules/
```

For a path outside the repository, save the draft again in the dashboard with a path under your rules folder. Then review with `git diff`, commit, and run [`koopla rules apply`](/docs/cli/rules-apply/). The apply removes the drafts it lands.
