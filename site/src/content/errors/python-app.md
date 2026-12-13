---
title: Init can't load the app object
---

## Why it happens

`koopla init` imports a Python app's FastAPI or Flask object to read its routes, its types and what it declares with `koopla`. It finds that object by reading every `.py` file without running it: a module-level `X = FastAPI(…)` or `X = Flask(…)`, or a Flask factory named `create_app` or `make_app`. Then it imports it. `error.reason` in `--json` output says which step failed:

- **`not_found`:** no file makes one, or `--target` names a module, an attribute or an object that isn't there. `files` counts the files init read.
- **`ambiguous`:** more than one file makes one, and init doesn't guess which your server runs. `candidates` lists each with its `--target` value.
- **`import_failed`:** the import raised. The error shows the exception and the line in your code it came from; `exception` holds its type, message, file and line.

The import runs with the shell's environment, without `KOOPLA_*` variables, and loads no `.env` file. A setting the app reads at import is the likeliest cause of a failure:

```console
$ npx koopla init

✓ Detected FastAPI 0.115  Python · uv

  ✕ Importing app.main:app raised KeyError
    init imports the app to read its routes and types, as uvicorn does. It
    loads no .env file.

    KeyError: 'DATABASE_URL'
      at app/db.py:8

    Try
    · fix it, then run init again: npx koopla init

  E-PYTHON-APP · koopla.dev/docs/errors/python-app
```

## What to try

- **Name the object** with `--target`, as uvicorn and `flask --app` take it: `npx koopla init --target invoicer.main:api`, or a factory, `--target app:create_app`. Give it again on every run: init keeps no state, and the `AGENTS.md` block it writes carries it.
- **An import that needs a setting:** read it when the app starts rather than at import, give it a default, or set it in the shell for this run: `DATABASE_URL=sqlite:// npx koopla init`.
- **A `ModuleNotFoundError`** usually means the app's packages aren't installed. Install them with the package manager, `uv sync` or `pip install -r requirements.txt`, then run init again.
