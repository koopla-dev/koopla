---
title: Hub can't be reached
---

## Why it happens

Nothing answered at the hub's address, so the request never reached a hub. The line under the headline says which of four things happened:

- `Nothing is listening on port 7400.` The connection was refused: no hub runs there, or it runs on another port.
- `No address found for <host>.` The name doesn't resolve.
- `The TLS handshake with <host> failed.` Often a self-signed certificate, or `https://` to a hub that serves plain HTTP.
- `<host> didn't answer in time.` A firewall dropped the request, or the hub is too busy.

The address comes from `--hub`, then `KOOPLA_HUB` in the environment, then `KOOPLA_HUB` in `.env.local`, then `http://localhost:7400`. The error says which one it used.

```console
$ npx koopla pair

  ✕ Can't reach a hub at http://localhost:7400
    Nothing is listening on port 7400.

    Try
    · start one: docker run -p 127.0.0.1:7400:7400 koopla/hub
    · or use another hub: npx koopla pair --hub https://hub.acme.internal

  E-HUB-UNREACHABLE · koopla.dev/docs/errors/hub-unreachable
```

This is the only error with exit code 3. A hub that answers with an error is [`E-HUB-ERROR`](/docs/errors/hub-error/), exit 1.

## What to try

- Start a hub, or check that it runs: see [self-hosting](/docs/self-hosting/).
- Point the command at the right hub with `--hub`, or fix `KOOPLA_HUB`.
- In CI, the hub has to be reachable from the runner. `localhost` there is the runner itself.
- When a change timed out, such as `rules apply` or `replay`, it may have reached the hub. Run the command again: its plan shows where things stand.
