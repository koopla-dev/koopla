---
title: No package.json here
---

## Why it happens

`koopla init` reads an app from its root folder: the one that holds its `package.json`. It found no `package.json` in the folder you ran it from.

This usually means you ran it one level too deep, such as in `src/` or `app/`, or at the root of a monorepo that keeps its apps in subfolders. When a folder above has a `package.json`, the error names it and gives the `cd` to get there. In `--json` output that folder is `package_json_in`.

```console
$ npx koopla init

  ✕ No package.json in this folder
    init runs in an app's root folder, next to its package.json.

    Try
    · run it in the app's root: cd ../.. && npx koopla init

  E-NO-PACKAGE-JSON · koopla.dev/docs/errors/no-package-json
```

## What to try

- Go to the app's root folder and run `npx koopla init` there.
- In a monorepo, run it once in each app's own folder, not at the workspace root.
- If the app has no `package.json` yet, create one first with `npm init -y`. Init reads the app's name and version from it.
