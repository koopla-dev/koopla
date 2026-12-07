---
title: Concepts
description: The few ideas Koopla is built on, what each one means on a hub, and where each is described in full.
---

## Apps and manifests

An **app** is anything that joins a hub: a web app with the SDK, or an MCP server. Each has an id, such as `shop`, unique on the hub.

An app describes itself in a **manifest**, `koopla.json`, kept in its repo. The manifest names the app's actions and events, gives a JSON Schema for each, and says how the hub reaches the app. It is the app's **contract**: other apps rely on it, and the hub checks every call and event against it. See [Manifest](/docs/manifest/).

## Actions and events

An **action** is something other apps may ask the app to do, such as `invoicer.create_invoice`. It has an `input` and an `output` schema.

An **event** is something that happened in the app, such as `shop.order.paid`. It has a `payload` schema. The app publishes it to the hub, which records it and runs the rules that listen for it.

Apps never call each other directly. Every call in 0.1 comes from a rule.

## Rules

A **rule** wires one app's event to another app's action. Its `map` builds the action's input from the event's payload, one [JSONata](https://docs.jsonata.org/) expression per field. Rules are YAML files in git, one per file, and reach the hub through `koopla rules apply`. The hub keeps them as numbered revisions, so a rollback restores an earlier set.

Before it accepts a rule, the hub checks it against both apps' manifests: the event and the action exist, every field the map sets is in the action's input, and every field it reads is in the event's payload. See [Rules](/docs/rules/).

## The hub

The **hub** is one binary, `koopla-hub`. It keeps every app's manifests, takes in events, runs the rules, sends the calls, and serves its dashboard and its HTTP API on the same port, 7400 by default. Its data is one SQLite file. See [Self-hosting](/docs/self-hosting/).

## Pairing and tokens

An app joins a hub by **pairing**. The operator creates a pairing code in the dashboard, and `koopla pair` exchanges it for the app's **token**, which the SDK sends on every request. A code works once, for 10 minutes.

The **operator** is whoever runs the hub. The operator token, printed when the hub first starts, can do everything: apply rules, create codes, revoke tokens. A **CI token** can only check one app's contract. See [Security](/docs/security/).

## Versions and contract checks

A manifest has a semantic `version`. Every new version is compared with the one before, and each change is **breaking** or **safe**, by the table in [spec §6](/spec/0.1/#6-versioning-and-compatibility). Removing a field is breaking; adding an optional input field is safe. A breaking change needs a new major version.

The hub also works out which rules use each breaking change. `koopla test` asks the hub the same question in CI, before you deploy. See [Contracts](/docs/contracts/).

## Pauses and pins

When an app publishes a version with a breaking change that a rule uses, the hub **pauses** that rule in the same step. The rule's events are held, not sent and not lost, for up to 72 hours. The rule resumes when the app restores what it uses, when the rule is updated, or when someone resumes it.

A **pin** holds a rule to an earlier version of one app while you fix it, for an app that still accepts the old input.

## Deliveries, retries and replay

Each call a rule makes is a **delivery**. When a call fails in a way that may pass next time, the hub retries it, up to the rule's `retry.attempts`, waiting about 30 seconds after the first attempt and twice as long each time, up to an hour. A call that can't pass, such as one the app refuses as invalid, isn't retried.

When an app can't be reached, the hub holds its calls until it hears from the app again, without spending attempts. Calls it still can't send fail 72 hours after their event.

The hub keeps events and their calls for 7 days. Within that time a failed call can be **replayed** once its cause is fixed, from the dashboard or with [`koopla replay`](/docs/cli/replay/). A replay sends the same call id, so an app that de-duplicates on it runs the call at most once.

## The audit log

The hub records every change made to it, such as a pairing, a rule apply or a revoked token, in an **audit log** that can't be edited. Each entry carries the hash of the one before, so `koopla audit verify` can show that none was changed or removed. See [Security](/docs/security/#the-audit-log).
