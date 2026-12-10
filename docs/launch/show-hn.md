# Show HN draft

_Draft for the owner to post after `v0.1.0` is tagged and koopla.dev serves the site. Hacker News renders plain text: blank lines make paragraphs, and lines indented by two spaces are code. Post it from the owner's account, as the author, and stay around to answer comments for the first few hours._

## Title

```text
Show HN: Koopla – connect your apps with rules in git, no AI at runtime
```

## URL

```text
https://github.com/koopla-dev/koopla
```

## Text

```text
Hi HN, I built Koopla, an open-source hub that lets small apps use each other's actions and events.

Once you've built a few small apps, you write the same glue between them: the shop calls the invoicer, the invoicer tells the mailer, and every link is a webhook someone has to remember. When one app renames a field, another breaks quietly, and nobody notices for days.

In Koopla, each app publishes a manifest (koopla.json) of the actions it offers and the events it emits, each with a JSON Schema. You connect them with rules kept in git:

  rule: invoice-on-order
  on: shop.order.paid
  call: invoicer.create_invoice
  map:
    billTo: $.customer.email
    amount: $.total
    currency: $.currency

The hub routes each event to the action its rule names. No AI decides what runs: the same event always leads to the same call. MCP-style self-description, but with the wiring written down and reviewed like code.

The part I care most about is contracts. `koopla rules apply` checks a rule against both apps' schemas before the hub accepts it. `koopla test` in an app's CI fails when its next version would break a rule on the hub. If a breaking version ships anyway, the hub pauses the rules it breaks and holds their events until they're fixed, then runs each one once.

What 0.1 has:

- koopla-hub: one Go binary, SQLite, the dashboard built in, self-hosted
- @koopla/sdk for JS/TS web apps; calls arrive as signed JSON-RPC 2.0 over HTTPS
- the koopla CLI: init (reads Next.js and Express apps), pair, rules apply, test
- MCP servers as apps: their tools become actions rules can call
- retries, an offline queue, replay of failed calls, and a hash-chained audit log
- the spec and JSON Schemas, Apache-2.0

Try it in about five minutes:

  docker run -d --name koopla-hub -p 127.0.0.1:7400:7400 -v koopla-data:/data ghcr.io/koopla-dev/hub:0.1
  docker logs koopla-hub
  npm install --save-dev koopla
  npx koopla init
  npx koopla pair --hub http://localhost:7400

The quickstart wires two example apps with one rule: https://koopla.dev/docs/quickstart/

Desktop apps over WebSocket, a local daemon and a Python SDK are next (0.2). The hub is AGPL-3.0; the SDK and CLI are MIT so your apps keep any license.

I'd love to hear what you'd connect first, and where the rule format gets in your way.
```
