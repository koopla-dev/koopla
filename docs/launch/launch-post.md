# Koopla 0.1: your apps describe themselves, you decide what runs

_Draft for the owner to post after `v0.1.0` is tagged and koopla.dev serves the site. Every command below is from the [quickstart](https://koopla.dev/docs/quickstart/) and the README._

---

Most of us now run a handful of small apps we built ourselves: a shop, an invoicer, a mailer, a tool that only our team uses. Each one does its job. Getting them to work together means glue code in every app, a webhook here, a cron job there, and the quiet hope that nobody renames a field.

Koopla 0.1 is an open-source hub for that glue. Each app publishes a manifest of the actions it offers and the events it emits, each with a JSON Schema. You connect them with rules kept in git. The hub routes each event to the action its rule names, and checks every app's contract so a changed app can't silently break the others.

No AI decides what runs. The same event always leads to the same call.

## One rule, two apps

A shop publishes `order.paid` when a customer pays. An invoicer offers a `create_invoice` action. Neither knows about the other. One rule connects them:

```yaml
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

`npx koopla rules apply` checks the rule against both apps' contracts before the hub runs it. If a mapped field doesn't exist, or its type doesn't match, the rule is refused and nothing changes on the hub.

## A changed app can't silently break the others

Say the invoicer's next version drops `currency`, which the rule sets. `npx koopla test` in the invoicer's CI catches it before the release:

```text
  ✕ create_invoice    input.currency  removed    breaking
  ✓ create_invoice    output          matches

  Rules this would break
  ✕ invoice-on-order   maps $.currency → create_invoice.currency
```

If the change ships anyway, the hub pauses the rule in the same step and holds the shop's events, for up to 72 hours. Once the rule is fixed and applied, each held event runs once.

## What 0.1 ships

- **The hub,** `koopla-hub`: one Go binary with its data in one SQLite file, and the dashboard built in. It keeps apps and their versions, takes in events, runs rules and calls actions with retries. Self-hosted: your data stays on your machines.
- **The JavaScript SDK,** `@koopla/sdk`, for web apps in TypeScript or JavaScript. Calls arrive over HTTPS as JSON-RPC 2.0, signed by the hub.
- **The CLI,** `koopla`: `init` writes an app's manifest from its code (Next.js and Express today), `pair` connects it to a hub, `rules apply` ships rules from git, and `test` checks a contract in CI.
- **MCP servers as apps,** over streamable HTTP or stdio. Their tools become actions that rules can call.
- **Trust built in:** contract checks on every publish, rules paused automatically when a change breaks them, an offline queue, replay of failed calls, and a tamper-evident audit log.
- **The spec,** with JSON Schemas for the manifest, the call messages, the rules and the hub's API, and shared fixtures every package tests against.

Each release's checksums and its Docker image are signed with Sigstore through GitHub's OIDC, with no long-lived key.

## Try it

Run the hub. At its first start it prints an operator token, once:

```sh
docker run -d --name koopla-hub -p 127.0.0.1:7400:7400 -v koopla-data:/data ghcr.io/koopla-dev/hub:0.1
docker logs koopla-hub
```

Or install the binary on Linux or macOS:

```sh
curl -fsSL https://koopla.dev/install.sh | sh
koopla-hub
```

Open `http://localhost:7400` and sign in with the token. Then, in your app (the CLI needs Node 24 or later):

```sh
npm install --save-dev koopla
npx koopla init
npx koopla pair --hub http://localhost:7400
```

The [quickstart](https://koopla.dev/docs/quickstart/) wires the shop and the invoicer from the repo's `examples/` folder in about five minutes.

## What's next

0.1 is web apps. 0.2 brings desktop apps over WebSocket, a local daemon and a Python SDK. Adapters and OS bridges come after that, and a stable spec with 1.0.

The hub and its dashboard are AGPL-3.0. The SDK, the CLI and the examples are MIT, so apps that use them can keep any license. The spec is Apache-2.0, so anyone can implement it.

Koopla is at [github.com/koopla-dev/koopla](https://github.com/koopla-dev/koopla). Issues marked "good first issue" are a good place to start, and questions are welcome in [Discussions](https://github.com/koopla-dev/koopla/discussions). We'd love to hear which apps you connect first.
