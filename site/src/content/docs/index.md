---
title: Introduction
description: Koopla is an open-source hub that lets apps use each other's actions and events, by rules you keep in git. Nothing at runtime is decided by AI.
---

## What Koopla does

Every app publishes a manifest, `koopla.json`: the actions other apps may call and the events it publishes, each with a JSON Schema. The hub routes events to actions by explicit rules that live in your repo. When an app publishes a new version of its manifest, the hub checks it against every rule that uses the app, so a changed app can't silently break the others.

The apps don't know about each other. A shop publishes `order.paid`, an invoicer serves `create_invoice`, and one rule connects them:

```yaml title="rules/invoice-on-order.yaml" file="examples/rules/invoice-on-order.yaml"
# When the shop takes a payment, the invoicer bills the customer (ADR-0018 §1).
rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.email
  amount: $.total
  currency: $.currency
retry:
  attempts: 5
```

## The parts

- **The hub,** `koopla-hub`: one Go binary with its data in one SQLite file. It keeps the apps and their versions, takes in events, runs the rules, calls actions with retries, and serves the dashboard on port 7400.
- **The SDK,** `@koopla/sdk`: what a JavaScript or TypeScript web or desktop app uses to publish its manifest, serve calls and publish events.
- **The CLI,** `koopla`: describes an app (`koopla init`), pairs it with a hub (`koopla pair`), applies rules from git (`koopla rules apply`) and tests contracts in CI (`koopla test`).
- **The spec:** the manifest, the call messages, the rules and the hub's API, with JSON Schemas for each. See the [spec](/spec/0.1/).

MCP servers can join as apps too: their tools become actions that rules call ([MCP servers](/docs/mcp-servers/)).

## What 0.1 covers

- Web apps, called over HTTPS with JSON-RPC 2.0, through the JavaScript SDK
- MCP servers, over streamable HTTP or stdio
- Contract checks on every publish, `koopla test` in CI, and rules paused automatically when a change breaks them
- Retries, an offline queue, replay of failed calls, and a tamper-evident audit log

Desktop apps over WebSocket and the [local daemon](/docs/local-daemon/), a hub on your own machine that starts at every login, come in 0.2 ([Desktop apps](/docs/desktop-apps/)). A Python SDK comes later.

## Licences

The hub and its dashboard are AGPL-3.0. The SDK, the CLI and the examples are MIT, so apps can embed them freely. The spec is Apache-2.0, so anyone can implement it.

## Where to start

:::cards

- [Quickstart](/docs/quickstart/) Run a hub and wire two apps with one rule.
- [Concepts](/docs/concepts/) Apps, events, actions, rules and contracts.
- [Web apps](/docs/web-apps/) Add the SDK to a JavaScript or TypeScript app.

:::
