---
title: The app's Python can't run the scan
---

## Why it happens

`koopla init` reads a Python app's routes and types by importing the app, as uvicorn and `flask run` do. It imports it in the app's own Python, so it sees the packages the app runs with. It looks for that Python in this order:

1. The active virtual environment, `$VIRTUAL_ENV`.
2. A `.venv/` or `venv/` folder in the app's root, or in a folder above it up to the repository's top.
3. `python3` on `PATH`.

It never runs `uv run`, `poetry run` or `pdm run`, which may install packages. It stops with this error when that Python can't run the scan:

- there is no Python at all, or it is older than 3.11 (`no_python`, `old_python`);
- the app's framework, FastAPI or Flask, doesn't import in it: its packages aren't installed (`packages_missing`);
- the app's code imports `koopla`, and the SDK isn't installed (`koopla_missing`).

The headline says what's missing, and the why says where init looked.

```console
$ npx koopla init

✓ Detected FastAPI 0.115  Python · uv

  ✕ This app's packages aren't installed in .venv
    fastapi doesn't import in its Python 3.13, so init can't load the app.

    Try
    · install them: uv sync
    · then run init again: npx koopla init

  E-PYTHON-ENV · koopla.dev/docs/errors/python-env
```

In `--json` output, `error.reason` is one of the four reasons above, `python` the version found (or `null`), `environment` where it was found (or `null` for `python3` on `PATH`), and `module` the package that doesn't import.

## What to try

Run the command the error gives. It comes from the app's package manager:

| Missing                | uv                      | Poetry                                  | PDM                           | pip                                         |
| ---------------------- | ----------------------- | --------------------------------------- | ----------------------------- | ------------------------------------------- |
| Python 3.11 or later   | `uv sync --python 3.11` | `poetry env use 3.11 && poetry install` | `pdm use 3.11 && pdm install` | `python3.11 -m venv .venv`, then install    |
| the app's packages     | `uv sync`               | `poetry install`                        | `pdm install`                 | `.venv/bin/pip install -r requirements.txt` |
| `koopla`, not declared | `uv add koopla`         | `poetry add koopla`                     | `pdm add koopla`              | `.venv/bin/pip install koopla`, and list it |

Then run `npx koopla init` again. If the app's environment lives somewhere init doesn't look, activate it first, so `$VIRTUAL_ENV` points at it.
