---
title: Unknown flag
---

## Why it happens

The command doesn't take the flag you passed. Usually it's a typo, such as `--hbu` for `--hub`, or a flag that belongs to another command. `--format` is one of these: only `koopla test` takes it, so any other command answers `E-UNKNOWN-FLAG`.

When a flag is close to one the command has, the CLI names it:

```console
$ koopla rules apply rules/ --hbu https://hub.example.com

  ✕ Unknown flag --hbu
    Did you mean --hub?

  E-UNKNOWN-FLAG · koopla.dev/docs/errors/unknown-flag
```

Nothing ran, and the exit code is 2. With `--json`, `error.suggestion` holds the flag it suggests and `error.try` the whole corrected command.

## What to try

- Fix the flag and run the command again.
- See the flags a command takes, including the global ones (`--json`, `--yes`, `--no-color`, `--help`, `--version`):

  ```console
  $ npx koopla rules apply --help
  ```

Each command's page in the [CLI reference](/docs/cli/) has the same table.
