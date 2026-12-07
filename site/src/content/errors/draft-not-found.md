---
title: Draft not found
---

## Why it happens

A draft is a rule edit saved in the dashboard, kept on the hub by rule id. `DELETE /api/v1/rule-drafts/{rule}` asked to discard the draft of a rule, and the hub has none by that id. The hub answers `404` with `draft_not_found` and the `rule`.

The draft is usually already gone:

- someone discarded it in another tab or session;
- `koopla rules apply` or `rules rollback` landed it. An apply removes every draft whose rule it now runs exactly as drafted.

`koopla rules pull` never deletes drafts, so it doesn't cause this.

## What to try

Nothing needs fixing: the draft you wanted to discard doesn't exist. The dashboard treats this answer as discarded.

To see which drafts the hub still holds, open the dashboard's Rules page with the Drafts filter, or call `GET /api/v1/rule-drafts`. Check the rule id in the path, including its case.
