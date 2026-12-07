---
title: Rule set revision not found
---

## Why it happens

Each apply or rollback that changes the hub's rules stores a new revision of the rule set, numbered from 1. Revision 0 is the empty set every hub starts with. The request named a revision number this hub has never stored.

The hub sends `404` with `revision_not_found`, and the `revision` it looked for, from:

- `GET /api/v1/rules/revisions/{revision}`, which reads one revision;
- `POST /api/v1/rules/plan` and `PUT /api/v1/rules` with `restore`, which plan or apply an earlier revision again.

```json
{
  "type": "https://koopla.dev/docs/errors/revision-not-found",
  "title": "Revision not found",
  "status": 404,
  "detail": "The rule set has no revision 7.",
  "code": "revision_not_found",
  "revision": 7
}
```

`koopla rules rollback` always restores the revision just before the active one, so it doesn't meet this.

## What to try

- List the revisions the hub has with `GET /api/v1/rules/revisions`. `GET /api/v1/rules` returns the active set with its `revision`.
- Check that the request went to the right hub: revision numbers belong to one hub.
- To go back one step, use [`koopla rules rollback`](/docs/cli/rules-rollback/).
