---
title: The pairing request is invalid
---

## Why it happens

The body of `POST /api/v1/pairings` breaks `PairingRequest` in the hub API schema. It takes either `{"code", "manifest"}`, for an app that publishes its own manifest, or `{"code", "mcp": {"app", "url"}}`, for an MCP server the hub lists. Sending both, neither, or a field of the wrong type is refused before the code is checked.

The hub answers `422` with the code `pairing_request_invalid`, and `problems` lists each place as `code`, `at` and `message`. The pairing code isn't spent.

`koopla pair` always sends a valid request, so this comes from your own client.

## What to try

- Fix the request at each `at` pointer. [The hub API](/docs/hub-api/) and the [`hub-api` schema](/spec/0.1/schemas/hub-api/) describe `PairingRequest`.
- Or pair with `koopla pair`, or `koopla pair --mcp` for an MCP server.
