<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/hero-dark.svg">
    <img src=".github/readme/hero-light.svg" width="860" alt="Koopla. Your apps describe themselves. You decide what runs.">
  </picture>
</p>

<p align="center">
  <a href="LICENSING.md"><img src="https://img.shields.io/badge/license-AGPL--3.0%20%C2%B7%20MIT-3A4A2A?style=flat-square&labelColor=262A33" alt="License: AGPL-3.0 and MIT"></a>
  <a href="spec/README.md"><img src="https://img.shields.io/badge/spec-0.1%20draft-4A3F22?style=flat-square&labelColor=262A33" alt="Spec: 0.1 draft"></a>
  <a href="https://github.com/koopla-dev/koopla/releases"><img src="https://img.shields.io/github/v/release/koopla-dev/koopla?include_prereleases&style=flat-square&label=release&labelColor=262A33&color=262A33" alt="Latest release"></a>
  <a href="https://github.com/koopla-dev/koopla/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/koopla-dev/koopla/ci.yml?branch=main&style=flat-square&label=ci&labelColor=262A33" alt="CI status on main"></a>
</p>

<p align="center">
  <a href="https://koopla.dev">Website</a> ·
  <a href="https://koopla.dev/docs">Docs</a> ·
  <a href="https://koopla.dev/spec">Spec</a> ·
  <a href="https://koopla.dev/changelog">Changelog</a> ·
  <a href="https://github.com/koopla-dev/koopla/discussions">Discussions</a>
</p>

## What is Koopla?

Koopla is an open-source hub that lets your apps use each other's capabilities. Each app publishes a manifest of the actions it offers and the events it emits. You connect them with rules kept in git. **No AI decides what runs**: the same event always leads to the same call.

- Works with web apps today, and with MCP servers as apps: their tools become actions. Desktop apps come in v0.2.
- Contract tests catch an app that changed shape before it breaks anything
- Self-hosted: one binary, your data stays on your machines

## See it work

<p align="center">
  <a href=".github/readme/demo-dark.svg">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/demo-dark.svg">
      <img src=".github/readme/demo-light.svg" width="860" alt="Terminal recording. A rule connects the shop's order.paid event to the invoicer's create_invoice action, and koopla rules apply checks and applies it. Then the invoicer's next version drops currency, and koopla test fails: one breaking change, and the rule invoice-on-order would break. The same steps are written out below.">
    </picture>
  </a>
</p>

The shop publishes `order.paid` when a customer pays. The invoicer offers a `create_invoice` action. Neither app knows about the other. One rule in git connects them:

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

`npx koopla rules apply` checks the rule against both apps' contracts before the hub runs it. Now the invoicer's next version drops `currency`, which the rule sets. `npx koopla test` catches it before the release:

```text
  invoicer@2.0.0 against hub.local · 1 rule uses this app

✓ Compared with v1.2.0, live on hub.local
✓ Compared with the code  koopla.json is up to date

  ✕ create_invoice    input.currency  removed    breaking
  ✓ create_invoice    output          matches

  Rules this would break
  ✕ invoice-on-order   maps $.currency → create_invoice.currency

  Two ways to fix it
  1  Keep the old fields and add the new ones beside them (safe)
  2  Release 2.0.0 and update the rules  npx koopla rules apply

✕ 1 breaking change · 1 passed · 0.4s
exit code 1 · koopla.dev/docs/contracts
```

If it ships anyway, the hub pauses the rule and holds the shop's events. Once the rule is fixed and applied, each event runs once. Both apps are in [`examples/`](examples/), and with the [quickstart](examples/README.md#quickstart) you can run this yourself in about five minutes.

## Quickstart

> [!NOTE]
> v0.1 isn't released yet, so the image and the npm packages below don't exist yet. Until they do, build from source with the [quickstart](examples/README.md#quickstart).

Run the hub. At its first start it prints an operator token, once:

```sh
docker run -d --name koopla-hub -p 127.0.0.1:7400:7400 -v koopla-data:/data ghcr.io/koopla-dev/hub:0.1
docker logs koopla-hub
```

Or install the binary on Linux or macOS, and run it. On Windows, download it from [Releases](https://github.com/koopla-dev/koopla/releases).

```sh
curl -fsSL https://github.com/koopla-dev/koopla/releases/latest/download/install.sh | sh
koopla-hub
```

Open [localhost:7400](http://localhost:7400) and sign in with the token. Then add Koopla to an app and pair it:

```sh
npm install --save-dev @koopla/cli
npx koopla init
npx koopla pair --hub http://localhost:7400
```

`koopla init` writes the app's contract to `koopla.json` and adds `@koopla/sdk`. `koopla pair` asks for a pairing code: create one in the dashboard under **Settings › Pairing and tokens**.

The full walkthrough, with two example apps and a rule, is in the [quickstart](examples/README.md#quickstart).

## Packages

| Folder                     | What it is                                                   | License    |
| -------------------------- | ------------------------------------------------------------ | ---------- |
| [`hub/`](hub/)             | `koopla-hub`, the server: one binary, the dashboard built in | AGPL-3.0   |
| [`dashboard/`](dashboard/) | The hub's web dashboard                                      | AGPL-3.0   |
| [`sdk-js/`](sdk-js/)       | `@koopla/sdk`, for TypeScript and JavaScript apps            | MIT        |
| [`cli/`](cli/)             | `@koopla/cli`, the `koopla` command: init, pair, test, rules | MIT        |
| [`spec/`](spec/)           | The manifest specification, its schemas and shared fixtures  | Apache-2.0 |
| [`examples/`](examples/)   | Two example apps and the quickstart                          | MIT        |
| [`design/`](design/)       | Every design artboard and the design tokens                  | MIT        |
| [`e2e/`](e2e/)             | The quickstart, end to end, on every pull request            | AGPL-3.0   |

Docs for contributors are in [CONTRIBUTING.md](CONTRIBUTING.md), the decisions in [`docs/adr/`](docs/adr/), and the licences per folder in [LICENSING.md](LICENSING.md).

## Roadmap

- [ ] **v0.1** Web apps, spec, hub, JS SDK
- [ ] **v0.2** Desktop apps, local daemon, Python SDK
- [ ] **v0.3** Adapters and OS bridges
- [ ] **v1.0** Stable spec, permissions, adapter index

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before your first PR: it lists the tools you need and the `make` targets CI runs. Questions and ideas go to [Discussions](https://github.com/koopla-dev/koopla/discussions).

## License

The hub and its dashboard are AGPL-3.0. The SDK, the CLI and the examples are MIT, so apps that use them can keep any license. The spec is Apache-2.0. [LICENSING.md](LICENSING.md) has every folder. Made in Germany.
