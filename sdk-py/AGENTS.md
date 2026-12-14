# sdk-py/: guide for coding agents

`koopla`: the library a Python web or desktop app uses to publish its manifest, serve its actions and publish its events through a hub. MIT, Python 3.11 or later, published to PyPI with `koopla-spec` by the release pipeline, never by hand ([ADR-0029 §14](../docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#14-the-python-sdk-and-the-adapters)). `pyproject.toml` keeps version `0.0.0`, and `make dist` stamps the release's. [ADR-0033](../docs/adr/0033-python-sdk-api-schemas-transports-packaging-and-init.md) decides its public API, where its code runs and its tooling; read it before you change anything here. It is `@koopla/sdk`'s Python form ([ADR-0011](../docs/adr/0011-js-sdk-public-api.md), [ADR-0031 §7](../docs/adr/0031-websocket-transport-sessions-offline-hold-and-sdk.md#7-the-js-sdk)), and keeps its behaviour, codes and messages.

## Commands

Run from the repo root. `make install` syncs the uv workspace first.

```sh
uv run pytest sdk-py/tests --ignore=sdk-py/tests/conformance   # unit, integration and quickstart tests
uv run pytest sdk-py/tests/conformance                         # against spec/fixtures
uv run ruff check sdk-py && uv run ruff format --check sdk-py
uv run mypy sdk-py && uv run lint-imports
make build-py                                                   # the wheels, installed in a fresh environment and smoke-tested
make check                                                      # before you push
```

CI also runs the tests on Python 3.11 with `--resolution lowest-direct`, so the lower bounds in `pyproject.toml` are tested. To run that locally without touching `.venv` or `uv.lock`, use another environment and put the lockfile back after: `UV_PROJECT_ENVIRONMENT=build/py311 UV_PYTHON=3.11 uv sync --all-packages --resolution lowest-direct`, then `uv run --no-sync pytest ...`, then `git checkout uv.lock`.

## Layout

| File           | Job                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `__init__.py`  | The public API, re-exports only                                                                                                              |
| `_app.py`      | `Koopla` and `Event`: declarations, connecting and its state, the heartbeat, a websocket app's reconnecting loop, publishing. Wires the rest |
| `_config.py`   | Options and environment → `Config`. Pure                                                                                                     |
| `_manifest.py` | Reads and checks `koopla.json`, matches it with the declarations, applies `KOOPLA_APP_URL`                                                   |
| `_types.py`    | Type hints → Pydantic `TypeAdapter`s; parse and dump by alias; `ValidationError` → problems                                                  |
| `_call.py`     | One call, whatever carried it: ADR-0011 §5's steps 5 to 11, split into prepare, the handler, and finish. Also an event's payload             |
| `_serve.py`    | `serve` and `aserve`: the HTTP steps 2 to 4 (connection, size, signature), then `_call.py`                                                   |
| `_replay.py`   | The replay cache, behind a lock                                                                                                              |
| `_hub.py`      | The hub's HTTP API with httpx, and its problems → typed errors                                                                               |
| `_socket.py`   | One WebSocket session with `websockets`: the handshake, frames, the ping and what each close code means                                      |
| `_runtime.py`  | The `koopla-io` thread and its loop; `run_sync`, `arun`; the reset after `fork()`                                                            |
| `_errors.py`   | `KooplaError`, its subclasses, `Mismatch`, `ActionError`                                                                                     |
| `fastapi.py`   | `koopla.fastapi.router`                                                                                                                      |
| `flask.py`     | `koopla.flask.blueprint`                                                                                                                     |

## Boundaries

- It may import `koopla-spec` and its runtime dependencies: `pydantic`, `httpx` and `websockets`. It never imports AGPL code (`hub/`, `dashboard/`): it reaches a hub over the network only. Another dependency needs ADR-0033 §11 updated first.
- The public API is everything `koopla/__init__.py`, `koopla.fastapi` and `koopla.flask` export. A change to it updates ADR-0033 §2 in the same PR. `init`'s scanner reads `Koopla.actions` and `Koopla.events`, so they stay.
- import-linter (root `pyproject.toml`) enforces ADR-0033 §11: only `_hub` imports httpx, only `_socket` imports `websockets`, only `fastapi.py` imports FastAPI or Starlette, only `flask.py` imports Flask or Werkzeug, the integrations import only the public `koopla` and `_serve`'s body limit, and the modules are layered as the table reads, top to bottom.
- The SDK never builds a schema or a manifest from code. `koopla.json` is the contract; the code's types parse and dump values, and `koopla init` turns them into schemas (ADR-0033 §3).
- Its own I/O runs on one daemon thread, `koopla-io`, which starts on the first `connect()`, call or publish and never on import. Only code on that loop changes the connection's state. A sync method called on that thread raises `RuntimeError`; never wait on it from there (ADR-0033 §5).
- `close()` ends what is in flight quietly: an attempt that started before it never turns the app online, and the hub client closes once its requests end.
- `serve`'s problems use only codes `spec/problem-codes.json` lists for apps, except `method_not_allowed`, which the framework answers. `tests/test_problem_codes.py` checks each code and status.
- Logs never carry an input, a result or a payload: only call ids, action names and problems' `at` and `code`.

## Tests

- Tests come first (ADR-0033 §14). `tests/support/hub.py` is a fake hub: Starlette on uvicorn, on a free port in its own thread, with the four endpoints the SDK calls and the socket route. It signs calls with `koopla_spec.callsig.sign`, records each request and handshake, can refuse a handshake with a status, answers pings unless told not to, and hands tests each socket to send frames on, close with a code or drop.
- `tests/conftest.py`'s `make_app` makes apps on the fake hub with short `Timers` and closes them after the test. Time and randomness come from `Timers` (`_app.py`), which tests replace through `Koopla._wire`; the public `Koopla()` has no clock option.
- `tests/quickstart/` runs the Docs artboard's Python sample as it is (`shop/app.py`, which ruff leaves alone), with Pydantic models and a `koopla.json`.
- `tests/conformance/` runs the SDK's own code against the shared fixtures: manifests through `_manifest.py`, payloads through the contract, calls through `serve` and again as frames on a websocket session, signatures through `serve` with the case's keys and clock. Responses and event messages stay on the spec's checker, because the SDK writes them and never reads them; `test_serve.py` rebuilds each valid response fixture.
- FastAPI is tested in process through httpx's `ASGITransport`, because Starlette's `TestClient` warns about httpx. Flask uses its own test client.
- Warnings are errors. A socket or task a test leaves open fails a later test as an unraisable exception, so close what you open. Wait for `on_connection` listeners rather than for `connection`: the state changes before listeners run.

## Designs

None. The Python sample on the Docs artboard shows how the SDK should feel to use; ADR-0033 §2 reads it:

- `design/source/Docs.dc.html` (`design/artboards/site/docs.png`)
