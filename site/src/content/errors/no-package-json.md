---
title: No app in this folder
---

## Why it happens

`koopla init` reads an app from its root folder: the one that holds its `package.json`, or in a Python app its `pyproject.toml`, `requirements.txt`, `setup.py` or `Pipfile`. It found none of them in the folder you ran it from.

This usually means you ran it one level too deep, such as in `src/` or `app/`, or at the root of a monorepo that keeps its apps in subfolders. When a folder above has one, the error names it and gives the `cd` to get there. In `--json` output that folder is `package_json_in`.

```console
$ npx koopla init

  ✕ No app in this folder
    init runs next to package.json, or in a Python app next to pyproject.toml,
    requirements.txt, setup.py or Pipfile.

    Try
    · run it in the app's root: cd ../.. && npx koopla init

  E-NO-PACKAGE-JSON · koopla.dev/docs/errors/no-package-json
```

## What to try

- Go to the app's root folder and run `npx koopla init` there.
- In a monorepo, run it once in each app's own folder, not at the workspace root.
- If a JavaScript app has no `package.json` yet, create one first with `npm init -y`. Init reads the app's name and version from it, or from `pyproject.toml`'s `[project]` in a Python app.
