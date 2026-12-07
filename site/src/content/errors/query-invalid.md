---
title: Query is invalid
---

## Why it happens

The hub answers `400` with `query_invalid` when a list or stats request has a query string its API schema refuses. The hub reads the query as a JSON object with one member per parameter, and checks it against the endpoint's query in the hub's API schema. These endpoints check their query:

- `GET /api/v1/events` and `GET /api/v1/event-stats`
- `GET /api/v1/audit`, `GET /api/v1/audit/stats` and `GET /api/v1/audit/export`
- `GET /api/v1/apps/{app}/compare`
- `GET /api/v1/rules/revisions`

Common causes:

- A parameter given twice, such as `?app=shop&app=budget`. It becomes an array, which the schema refuses. Lists of values are one parameter separated by commas: `?status=failed,paused`.
- An unknown parameter, or a value outside what the schema allows, such as `limit=1000`.
- A time that isn't RFC 3339, such as `since` on the audit stats.
- `before` or `limit` on the audit export, which takes only the filter.

`problems` lists each one, with `at` naming the parameter, such as `/limit`.

## What to try

Fix the parameter that each item of `problems` names, and send each parameter once. The dashboard builds valid queries, so you meet this code from your own client.
