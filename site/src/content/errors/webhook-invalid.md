---
title: Webhook settings are invalid
---

## Why it happens

The hub answers `422` with `webhook_invalid` when the body of `PUT /api/v1/audit/webhook` breaks `AuditWebhookRequest` in the hub's API schema. Nothing was changed.

The body takes `enabled`, which is required, and `url`, and nothing else. `url` must be an absolute `http` or `https` URL of at most 2048 characters, and it is required when `enabled` is `true`. The problem's `problems` list says what is wrong, each with an `at` pointer into the body.

## What to try

Send an absolute URL with `enabled`:

```json
{ "url": "https://logs.example.com/koopla", "enabled": true }
```

- Include the scheme: `logs.example.com/koopla` is refused.
- To turn the webhook off, send `"enabled": false`.

:::note
This check is only about the shape of the URL. Whether the hub may connect to the address is decided when it sends. A refusal then shows in the webhook's status as `lastError.code` `url_not_allowed`, not as this error.
:::

See [Security](/docs/security/) for the audit log and its webhook.
