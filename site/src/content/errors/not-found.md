---
title: No API endpoint here
---

## Why it happens

No endpoint answers this method and path. The hub serves its API under `/api/v1/`, and answers any other path under `/api/` with `404` and the code `not_found`. The detail names what was asked: `No API endpoint answers GET /api/v1/rule.`

Common causes:

- A typo in the path, or a path from another version of the API.
- The right path with the wrong method, such as `GET` where the endpoint takes `POST`.
- A rule revision that isn't a whole number, such as `GET /api/v1/rules/revisions/latest`.

The hub checks the credential before it routes, so a request with no valid token gets [`unauthenticated`](/docs/errors/unauthenticated/) instead, whatever the path.

Something the API has but can't find has its own code, such as [`app_not_found`](/docs/errors/app-not-found/) or [`rule_not_found`](/docs/errors/rule-not-found/).

## What to try

- Check the method and the path against `hub-api.schema.json` in the [spec](/spec/).
- Check that the hub's address has no extra path. `KOOPLA_HUB` is the hub's root, such as `https://hub.example.com`, and the client adds `/api/v1/…`.
- Use the SDK or the CLI where you can: they build the paths for you.
