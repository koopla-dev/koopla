---
title: Unknown command
---

## Why it happens

`koopla` read the words before the first flag as a command, and it has no command by that name. A typo is the usual cause, or a command from a newer release than the one installed. The CLI suggests the closest command when one is close enough, such as `rules apply` for `rule apply`:

```console
$ koopla rule apply

  ✕ Unknown command "rule apply"
    Did you mean koopla rules apply?

  E-UNKNOWN-COMMAND · koopla.dev/docs/errors/unknown-command
```

When nothing is close, it says `Run koopla --help to see every command.` instead. Nothing ran, and the exit code is 2.

## What to try

- Run the suggestion, or list every command:

  ```console
  $ npx koopla --help
  ```

- Check which version you're running with `npx koopla --version`. The [CLI reference](/docs/cli/) lists the commands of the latest release.
