---
title: An argument or flag value isn't right
---

## Why it happens

The command needs an argument you didn't give, or a value it can't use. The headline names the argument or flag first, then what's wrong with it. Some examples:

- A required argument is missing: `<name> is missing`.
- `--hub` or `KOOPLA_HUB` isn't a hub address. An address uses `http://` or `https://`, with no user name, password, query or fragment.
- `koopla test --format` has a value other than `text` or `github`, or `--format github` comes with `--json`. A run prints one machine format.
- A `koopla replay` selection flag, such as `--since`, has a value it can't read.

```console
$ npx koopla pair --hub "hub.acme.internal?x=1"

  ✕ --hub hub.acme.internal?x=1 isn't a hub address
    Use http:// or https://, with no query.

    Try
    · see its arguments and flags: npx koopla pair --help

  E-BAD-ARGUMENT · koopla.dev/docs/errors/bad-argument
```

Nothing ran, and the exit code is 2. With `--json`, `error.argument` names the argument or flag.

## What to try

Read the line under the headline when there is one: it says what a good value looks like. Then check the command's arguments and flags:

```console
$ npx koopla <command> --help
```

The same tables are on each page of the [CLI reference](/docs/cli/).
