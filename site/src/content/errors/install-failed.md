---
title: Couldn't add the SDK
---

## Why it happens

At the end of a run, `koopla init` adds `@koopla/sdk` with the app's package manager: `pnpm add`, `yarn add`, `bun add` or `npm install`. That command exited with an error.

By then `koopla.json` and `AGENTS.md` are already written, and the error says so. Only the SDK is missing. Under the error, init prints the last lines the package manager printed. In `--json` output, `command`, `exit_code` and the whole `output` are in `error`.

Common causes are no network, a registry that needs a login, or a lockfile the package manager refuses to change.

## What to try

Read the package manager's lines in the error, fix what they name, and add the SDK yourself:

```console
$ pnpm add @koopla/sdk
```

There is no need to run init again: its files are written.

To have init write the files and leave the install to you, for example in a locked-down CI job, skip the step. The command to run goes into the Next block:

```console
$ npx koopla init --no-install
```

Init skips this step on its own when `@koopla/sdk` is already a dependency.
