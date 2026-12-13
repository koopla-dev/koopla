Run `koopla init` in an app's root folder, next to its `package.json`. It reads the code, asks which routes and server actions other apps may call and which events the app publishes, and writes `koopla.json` with a JSON Schema for each from your TypeScript types. It also writes a block into `AGENTS.md` that tells your coding tool to keep the manifest current, and adds `@koopla/sdk`.

It reads Next.js apps that use the app router (`app/` or `src/app/`), Express apps, and FastAPI and Flask apps in Python. In any other app, write `koopla.json` by hand: see [the manifest](/docs/manifest/).

In a Python app, init imports the app in the app's own Python to read its routes and type hints: run it with the app's virtual environment active and its packages installed. `--target` names the app object when init finds none or several ([Web apps](/docs/web-apps/#python-apps)).

Every question comes before the first write, so Ctrl-C leaves nothing behind. Run it again whenever the code changes. A later run starts from the `koopla.json` that is there, shows a plan and asks before it writes. It keeps what you edited by hand: descriptions, formats and schemas you filled in.

## Examples

Describe an app for the first time, answering the questions:

```console
$ npx koopla init
```

See what a run would change, and write nothing:

```console
$ npx koopla init --dry-run
```

After changing the code, update `koopla.json` with every default. `--yes` never removes an entry and never adds an endpoint the code doesn't declare through the SDK:

```console
$ npx koopla init --yes
```

Answer every question with flags, for a script. `--actions ""` chooses no actions:

```console
$ npx koopla init --actions refund_order,get_order --events order.paid --yes
```

Set the app id when `package.json`'s `name` isn't one (lowercase letters, digits and `-`, starting with a letter):

```console
$ npx koopla init --app shop-web
```

Write the files, and print the command that adds the SDK instead of running it:

```console
$ npx koopla init --no-install
```

## What it prints

A first run in a Next.js app:

```console
$ npx koopla init

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected Next.js 16  app router · TypeScript · pnpm
✓ Found 3 routes and 1 server action  in <0.1s

Which of these should other apps be able to call?
  ◉ refund_order       POST /api/orders/[id]/refund
  ◉ get_order          GET  /api/orders/[id]
  ◯ list_products      GET  /api/products
  ◉ create_discount    server action · lib/discounts.ts
  space to toggle · a for all · enter to confirm
› 3 of 4 selected ✓

Events · found in your webhook handlers and database writes
  + order.paid         app/api/stripe/route.ts:18
  + refund.created     lib/refunds.ts:42
› Publish these 2 events? (Y/n) yes

✓ Built 5 schemas  1 needs a look
  ! refund_order.input.reason is any  app/api/orders/[id]/refund/route.ts:9
    It accepts any value for now. Type it in code or set it in koopla.json.

✓ wrote koopla.json       3 actions · 2 events · 5 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current
✓ added @koopla/sdk       pnpm add · <0.1s

  Your code doesn't serve these yet. AGENTS.md tells your coding tool how.

┃ Next
┃ 1  Run a hub         docker run -p 127.0.0.1:7400:7400 koopla/hub
┃ 2  Pair this app     npx koopla pair

Docs koopla.dev/docs/quickstart · add --json for machine-readable output
```

On a first run, actions declared with the SDK, server actions, `POST`, `PUT` and `PATCH` routes, and `GET` routes on one item are chosen by default. `GET` routes on a collection and `DELETE` routes are not: choose them on purpose. `--yes` chooses only what the SDK declares, and lists the rest unchosen, as the question shows them. A value whose type init can't describe is left open, and [`W-SCHEMA-ANY`](/docs/errors/schema-any/) names it.

The line before Next depends on what was written. When `koopla.json` has actions or events your code doesn't declare with the SDK yet, it is the one above. When it has none, because `--yes` found nothing declared with the SDK or you chose nothing, init says so and how to choose:

```text
  Other apps can't use this app yet. Choose what they can with npx koopla init.
```

Run `npx koopla init` without `--yes` to see the list again, or name your choices with `--actions` and `--events` in a script. When init found nothing at all to offer, [`W-NOTHING-FOUND`](/docs/errors/nothing-found/) says why instead. When your code declares something with the SDK that you left out, [`W-MANIFEST-MISMATCH`](/docs/errors/manifest-mismatch/) says so instead.

A later run shows a plan of what changes in `koopla.json`, and asks before it writes:

```console
$ npx koopla init

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected Next.js 16  app router · TypeScript · pnpm
✓ Read koopla.json  shop@0.1.0 · 3 actions · 2 events
✓ Found 4 routes and 1 server action  in <0.1s

Which of these should other apps be able to call?
  ◯ cancel_order       POST /api/orders/[id]/cancel
  ◉ refund_order       POST /api/orders/[id]/refund
  ◉ get_order          GET  /api/orders/[id]
  ◯ list_products      GET  /api/products
  ◉ create_discount    server action · lib/discounts.ts
  space to toggle · a for all · enter to confirm
› 3 of 5 selected ✓

✓ Built 5 schemas

  Plan for koopla.json · shop@0.1.0

  ~ refund_order    input adds note
  ~ Order           schema · total is now string, was number

  2 to change · 8 unchanged

! koopla.json changes, and version is still 0.1.0
    If a hub already has 0.1.0, bump version: a major bump if it breaks callers.

› Write these changes? (Y/n) yes

✓ updated koopla.json     2 changed

Docs koopla.dev/docs/cli/init · the app publishes it the next time it connects
```

A later run asks a question only when something defaults to not chosen, such as a new route. When nothing changed, it prints `✓ koopla.json is up to date` and writes nothing. Init never bumps `version`: see [`W-VERSION-UNCHANGED`](/docs/errors/version-unchanged/).

Other warnings it can print: [`W-NOTHING-FOUND`](/docs/errors/nothing-found/) when it found nothing in the code to offer, [`W-SDK-UNRESOLVED`](/docs/errors/sdk-unresolved/) when the code declares actions or events with the SDK and init can't read them until the SDK is installed, [`W-MANIFEST-STALE`](/docs/errors/manifest-stale/) when `koopla.json` keeps an entry init can't find in the code, [`W-MANIFEST-MISMATCH`](/docs/errors/manifest-mismatch/) when it names other actions or events than the code declares with the SDK, and [`W-AGENTS-MD-MARKERS`](/docs/errors/agents-md-markers/) when it left `AGENTS.md` alone.

### Exit codes

- `0`: done, with or without warnings. Also when you answer no to the plan, or with `--dry-run`.
- `1`: init stopped. [`E-NO-PACKAGE-JSON`](/docs/errors/no-package-json/), [`E-FRAMEWORK-UNSUPPORTED`](/docs/errors/framework-unsupported/), [`E-MANIFEST-INVALID`](/docs/errors/manifest-invalid/), [`E-MANIFEST-YAML`](/docs/errors/manifest-yaml/) or [`E-INSTALL-FAILED`](/docs/errors/install-failed/).
- `2`: a usage error. With no terminal, a question that no flag answers fails with [`E-NEEDS-ANSWER`](/docs/errors/needs-answer/). A name in `--actions` or `--events` that isn't one of the choices fails with [`E-BAD-ARGUMENT`](/docs/errors/bad-argument/).
- `130`: you pressed Ctrl-C.

### JSON

With `--json`, init prints one object and asks nothing, so answer the questions with `--yes` or the flags. It holds the app, what was found and what changed:

```json
{
  "ok": true,
  "app": "shop",
  "version": "0.1.0",
  "dry_run": false,
  "frameworks": [
    {
      "id": "next",
      "name": "Next.js",
      "version": "16.5.0",
      "detail": "app router"
    }
  ],
  "package_manager": "pnpm",
  "files": { "koopla.json": "created", "AGENTS.md": "created" },
  "changes": [
    { "kind": "action", "name": "refund_order", "change": "added" },
    { "kind": "event", "name": "order.paid", "change": "added" },
    { "kind": "schema", "name": "Refund", "change": "added" },
    { "kind": "file", "name": "AGENTS.md", "change": "added" },
    { "kind": "dependency", "name": "@koopla/sdk", "change": "added" }
  ],
  "counts": { "actions": 3, "events": 2, "schemas": 5 },
  "sdk": "added",
  "warnings": [
    {
      "code": "W-SCHEMA-ANY",
      "at": "/actions/refund_order/input/properties/reason",
      "message": "refund_order.input.reason is any. It accepts any value for now. Type it in code or set it in koopla.json.",
      "reason": "any",
      "file": "app/api/orders/[id]/refund/route.ts",
      "line": 9
    }
  ],
  "next": ["docker run -p 127.0.0.1:7400:7400 koopla/hub", "koopla pair"]
}
```

`changes` is shortened here. Each file in `files` is `created`, `updated` or `unchanged`, and `sdk` is `added`, `present` (already a dependency) or `skipped` (`--no-install`, `--dry-run`, or a declined plan). A changed entry carries `details`, such as `["input adds note"]`.

## How the manifest is filled in

- `app` is `package.json`'s `name` without its scope. When it doesn't fit, init asks, and offers a fixed-up name as the default.
- `version` is `package.json`'s `version` when it is semver, and `0.1.0` otherwise.
- `transport.url` is `http://localhost:<port>/api/koopla` for Next.js and `http://localhost:<port>/koopla` for Express. The port comes from the dev script's `-p` or `--port`, or a literal in `listen()`, and is `3000` otherwise. In production, set `KOOPLA_APP_URL`: see [web apps](/docs/web-apps/).
- The package manager comes from `packageManager` in `package.json`, then a lockfile (`pnpm-lock.yaml`, `bun.lock`, `yarn.lock` or `package-lock.json`). With neither, init uses npm.

On a later run, `app`, `version` and `transport` are never changed.
