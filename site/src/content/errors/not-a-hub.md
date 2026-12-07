---
title: That address isn't a Koopla hub
---

## Why it happens

Every command that talks to a hub first checks that a hub answers. It sends `GET /api/v1/hub` with no token, and a Koopla hub always answers that with `401` and the problem code `unauthenticated`. Something answered at the address, but not like that.

The error names what came back:

- **A status**, such as `It answered 200 where a hub asks for a token.` Another server runs at that address or port, such as a dev server on `7400`.
- **A redirect**, such as `It redirects to http://localhost:7400/login`. The CLI never follows redirects, so a login page or a proxy in front of the hub stops it.

Later requests in the same run can end here too, when an answer isn't JSON the hub's API would send.

## What to try

- Check what runs on the port. The default hub is `http://localhost:7400`.
- Give the hub's own address, including any path it is served under:

  ```console
  $ npx koopla pair --hub https://hub.acme.internal
  ```

- Check `KOOPLA_HUB` in your shell and in `.env.local`. The CLI uses `--hub` first, then the environment, then `.env.local`, then `http://localhost:7400`.
- If a proxy redirects, point the CLI at the address the redirect ends on, or let the API paths through without a login.

[Self-hosting](/docs/self-hosting/) covers running a hub behind a proxy.
