Run `koopla pair` once per app, in the folder that holds its `koopla.json`. It trades a one-time pairing code for an app token, publishes the app's manifest to the hub, and saves the token to `.env.local` so the SDK can connect. Run it again with a new code whenever you need a new token.

Get a code from the hub's dashboard, under Settings › Pairing. A code works once, for 10 minutes.

On the [local daemon](/docs/local-daemon/), there is no code to get: `pair` makes one itself with the daemon's operator token, and says `Made a code on the local hub`. `--code` still wins, and when the daemon refuses its token file, `pair` warns with [`W-DAEMON-TOKEN-REFUSED`](/docs/errors/daemon-token-refused/) and asks for a code as it does on any hub.

## Examples

Pair with the hub on this machine. `koopla pair` looks for one at `http://localhost:7400` and asks for the code:

```console
$ npx koopla pair
```

Pair with a hub somewhere else. A bare host gets `https://`, unless it is `localhost` or `127.x.x.x`:

```console
$ npx koopla pair --hub hub.acme.internal
```

Pair without questions, in a script. `--yes` takes the hub it finds, and `--code` answers the code:

```console
$ npx koopla pair --yes --code KPL-7Q4-M2X
```

The code can be typed in any case, with or without spaces, hyphens and `KPL`: `kpl 7q4 m2x` works too.

Pair an MCP server by its address. Run it in any folder: it reads and writes no files, and the hub lists the server's tools itself. `--app` answers the app id:

```console
$ npx koopla pair --mcp https://mailer.acme.internal/mcp --app mailer
```

[MCP servers](/docs/mcp-servers/) covers what the hub publishes from the tools and the warnings `pair` prints: [`W-MCP-TOOL-SKIPPED`](/docs/errors/mcp-tool-skipped/) and [`W-MCP-PATTERN-DROPPED`](/docs/errors/mcp-pattern-dropped/). It fails with [`E-MCP-UNREACHABLE`](/docs/errors/mcp-unreachable/) when the hub can't list the tools, and [`E-APP-MANAGED`](/docs/errors/app-managed/) when the hub's MCP config already declares the app. Neither spends the code.

## What it prints

```console
$ npx koopla pair

  Pair shop with a hub

› Hub address (found one running on localhost:7400) http://localhost:7400
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
✓ Code accepted · single use, now spent
✓ Published shop@2.4.1  3 actions · 2 events
✓ 2 rules use shop · all compatible

✓ token saved to .env.local as KOOPLA_TOKEN · already in .gitignore

  ✓ shop is paired with hub.local
    scopes      actions:serve · contracts:publish · events:publish
    dashboard   http://localhost:7400/apps/shop

The SDK connects when your app starts, so restart it if it's running.
```

The token line says where the token went. `KOOPLA_HUB` is written beside `KOOPLA_TOKEN` when the hub isn't `http://localhost:7400`, or when `.env.local` already has the line. If git doesn't ignore `.env.local` yet, the line says it was added to `.gitignore`. When you pair again, the line reads `token replaced in .env.local`, and the old token keeps working until you revoke it:

```console
✓ token replaced in .env.local as KOOPLA_TOKEN · already in .gitignore
  The old token kpl_live_9c1e still works. Revoke it in Settings › Pairing.
```

### Warnings

- [`W-PLAIN-HTTP`](/docs/errors/plain-http/) when the hub is on another machine and its address is `http://`.
- [`W-ENV-SHADOWED`](/docs/errors/env-shadowed/) when `KOOPLA_TOKEN` or `KOOPLA_HUB` is also set in your shell, so the app won't use what `pair` wrote.

### When a rule breaks

If the new manifest breaks a rule that uses the app, the hub pauses that rule. The app is still paired and the token is saved, but the run ends with [`E-RULES-INCOMPATIBLE`](/docs/errors/rules-incompatible/) and exit code 1.

### Exit codes and JSON

`0` when the app is paired and no rule was paused. `1` for a refused code, an invalid manifest or a paused rule. `2` when a question has no answer and there is no terminal ([`E-NEEDS-ANSWER`](/docs/errors/needs-answer/)). `3` when no hub answers ([`E-HUB-UNREACHABLE`](/docs/errors/hub-unreachable/)).

With `--json`, nothing is asked, so pass `--code`, and `--hub` or `--yes`. The result never holds the token itself, only its prefix:

```json
{
  "ok": true,
  "app": "shop",
  "version": "2.4.1",
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "published": { "actions": 3, "events": 2 },
  "rules": { "using": 2, "compatible": 2, "paused": [] },
  "token": {
    "id": "tok_5d1c0b7e9a2f4c11",
    "prefix": "kpl_live_3f9a",
    "scopes": ["actions:serve", "contracts:publish", "events:publish"]
  },
  "env_file": {
    "path": ".env.local",
    "change": "created",
    "variables": ["KOOPLA_TOKEN"],
    "replaced": null
  },
  "gitignore": { "path": ".gitignore", "change": "unchanged" },
  "dashboard": "http://localhost:7400/apps/shop",
  "warnings": [],
  "next": []
}
```

`rules.paused` lists each paused rule with the hub's findings. `env_file.replaced` is the old token's prefix when one was replaced.

## Safe to retry

Every check runs before the code is sent: the manifest, the hub, and whether `.env.local` and `.gitignore` can be written. A failure there, or Ctrl-C, changes no file and leaves the code unspent. The hub also refuses the code without spending it when the manifest is invalid or its version conflicts.

`pair` reads `KOOPLA_APP_URL` from the environment or `.env.local` and sets the manifest's `transport.url` to it before publishing, as the SDK does. See the [quickstart](/docs/quickstart/) for the whole flow, and [security](/docs/security/) for what the token can do.
