---
title: Hub API
description: The hub serves a JSON API under `/api/v1`, for scripts and tools that manage it. The dashboard, the CLI and the SDK use the same API.
---

The routes and their bodies are defined once, in [spec §8](/spec/0.1/#8-the-hubs-api) and in the [`hub-api` schema reference](/spec/0.1/schemas/hub-api/), which has an entry for every request and response body. This page covers what every request has in common.

## Base address

The API is on the same address and port as the dashboard, under `/api/v1`. With the hub's defaults that is `http://localhost:7400/api/v1`. Behind a reverse proxy, use the proxy's address ([Self-hosting](/docs/self-hosting/#tls-and-a-reverse-proxy)).

## Authentication

Every route needs a token, sent as a bearer token:

```console
$ curl -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" http://localhost:7400/api/v1/hub
{"name":"hub.local","version":"0.1.0","health":{"status":"ok","checks":[{"name":"store","status":"ok"}]}}
```

- **Most routes are the operator's:** reading apps and events, rules, tokens, the audit log and replays. Use the operator token.
- **An app's token** may publish its own manifest, send its heartbeat, publish its events and read the call keys, as its scopes allow ([Security](/docs/security/#tokens-and-scopes)). A desktop app's token with `actions:serve` also opens its connection, `GET /api/v1/apps/{app}/socket` ([WebSocket connections](#websocket-connections)).
- **A CI token** may only check its app's contract, with `POST /api/v1/manifests/check`.
- **`POST /api/v1/pairings`** is the one route without a token: the pairing code in its body is the credential.

A request without a valid token gets `401` and nothing else, so an unauthenticated client learns only that a Koopla hub is there.

## Requests

- Bodies are JSON, sent with `Content-Type: application/json`. Other content types are refused with `415` `unsupported_media_type`, and a body that isn't JSON with `400` `not_json`.
- A body is at most 1 MiB.
- Names are camelCase, and times are RFC 3339 in UTC with milliseconds, such as `2026-12-07T14:50:48.601Z`.
- The hub answers no CORS requests, and refuses a write from a browser page on another origin with `403` `cross_origin`. Call the API from a server or a script.

## Problems

Every error is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem, sent as `application/problem+json`, with a stable `code`:

```json
{
  "type": "https://koopla.dev/docs/errors/app-not-found",
  "title": "App not found",
  "status": 404,
  "detail": "No app with the id \"nope\" has published a manifest to this hub.",
  "code": "app_not_found",
  "app": "nope"
}
```

- **Branch on `code`,** never on `title` or `detail`, which are for people and may change.
- **`type`** links to the code's page under [Errors](/docs/errors/), which says why it happens and what to try.
- Some problems carry more members, such as `app` above, `scope` on a `403` `forbidden`, or `problems` on a `422`: a list of `{ code, at, message }`, where `at` is a JSON Pointer into the request.

## WebSocket connections

`GET /api/v1/apps/{app}/socket` is where a desktop app opens its connection, as a WebSocket with the subprotocol `koopla.v1`, and takes its calls on it ([Desktop apps](/docs/desktop-apps/)). Only the app's own token with `actions:serve` opens one, sent as `Authorization: Bearer`; the operator token can't. The hub checks the request before it upgrades, and refuses it with a problem: `401`, `403` `forbidden`, `404` `app_not_found`, or `409` [`not_websocket`](/docs/errors/not-websocket/) when the app's current manifest has another transport. [Spec §7, "Over WebSocket"](/spec/0.1/#over-websocket) describes the messages and the close codes.

## The live stream

`GET /api/v1/stream` is a Server-Sent Events stream that says what changed on the hub. It carries no payloads or inputs: a client refetches what it shows from the other routes. Clients must ignore message types and topics they don't know, because new ones arrive without a new version. [Spec §8](/spec/0.1/#8-the-hubs-api) describes the messages.
