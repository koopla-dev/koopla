---
title: Something went wrong inside Koopla
---

## Why it happens

A bug, not something you did. It comes from one of two places.

**The CLI** hit an error it has no code for. It prints the error's message under the headline and exits 1:

```console
$ npx koopla init

  ✕ Something went wrong inside koopla
    Cannot read properties of undefined (reading 'name')

    Try
    · run it again with: KOOPLA_DEBUG=1 npx koopla init
    · report it: github.com/koopla-dev/koopla/issues

  E-INTERNAL · koopla.dev/docs/errors/internal
```

**The hub** failed while it handled a request. It answers `500` with the code `internal` and the detail `The hub could not complete the request. Its log has the details.` It logs the method, the path and the error, never a token or a request body. The CLI shows this as [`E-HUB-ERROR`](/docs/errors/hub-error/) with `(internal)`, and the SDK throws a `HubError`.

## What to try

- Run the command again. Some failures, such as a locked database, pass.
- For the CLI, set `KOOPLA_DEBUG=1` to print the stack trace to stderr:

  ```console
  $ KOOPLA_DEBUG=1 npx koopla init
  ```

- For the hub, find the `request failed` line in its log for the same path.
- [Open an issue](https://github.com/koopla-dev/koopla/issues) with the command, the stack trace or the log line, and the versions (`koopla --version`). Leave out tokens and `.env.local`.
