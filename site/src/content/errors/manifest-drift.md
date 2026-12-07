---
title: koopla.json is behind the code
---

## Why it happens

Besides the contract check, `koopla test` reads the app's code as `koopla init` does. Here `koopla init` would change `koopla.json`: an action or event was added, removed or changed in the code, and nobody ran `koopla init` again. So the check compared an older contract than the one the app serves, and its result may be wrong.

The output lists the changes under "What koopla init would change", in the words `koopla init` uses. This is a warning: the exit code doesn't change. With `--json`, `drift` has `status: "behind"` and the `changes`.

The comparison is skipped, with a line that says why, when there is no `package.json` beside `koopla.json`, the app's dependencies aren't installed, `koopla init` finds no actions or events, or reading the code fails.

## What to try

Update `koopla.json` from the code, review the change, commit it, and test again:

```console
$ npx koopla init
$ npx koopla test
```

In CI, install the app's dependencies before `koopla test`, with the app's own package manager, so the code can be compared. See [`koopla init`](/docs/cli/init/), [`koopla test`](/docs/cli/test/) and [Manifest](/docs/manifest/).
