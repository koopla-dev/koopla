# ADR-0033: The Python SDK: the app object, schemas from type hints, serving, both transports, packaging and `koopla init` for Python

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** BORG-422

## Context

Lots of vibe-coded backends are FastAPI or Flask. BORG-422 adds a Python SDK:

- a package, `koopla` on PyPI, with the same concepts as `@koopla/sdk`: declare actions and events, publish events, serve calls
- schemas from type hints and Pydantic models
- FastAPI and Flask integrations, and the HTTP and WebSocket transports
- `koopla init` detects Python projects and uses this SDK

It is done when the conformance suite passes, and when a FastAPI version of `examples/invoicer` works with the existing shop example. Publishing to PyPI waits for BORG-473 and BORG-419 and is not part of "done when". The PM asked for an API as close to `@koopla/sdk` as possible.

**What is already fixed elsewhere:**

- **[ADR-0011](0011-js-sdk-public-api.md):** the JS SDK. `koopla.json` is the one contract, kept in git, and the SDK never builds a manifest from code (§2). Configuration from options, then `KOOPLA_*` variables, then defaults, and never from `.env` files (§3). `connect()` publishes the manifest, fetches the call keys and starts a 30-second heartbeat (§4). Eleven serving steps, each with its answer (§5). Publishing is one attempt with no queue (§6). Every thrown error is a typed `KooplaError` (§7).
- **[ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md):** the WebSocket binding (§2) and how an SDK keeps a `websocket` app connected: publish over HTTPS, then open the socket; a JSON-RPC `ping` every 30 seconds; backoff from 1 to 60 seconds; close codes to states; `connection` and `onConnection` (§7). It names this issue as one that speaks the binding.
- **[ADR-0004](0004-conformance-fixtures-checker-and-runner.md) §4:** one checker and one runner per language, in `spec/`, because the problem rules and README §5's checks are "too subtle to write more than once in each language". Its consequences name "the Python SDK in P4" as an implementation that runs the fixtures with a runner of its own.
- **[ADR-0003](0003-spec-layout-versioning-and-consumption.md) §3:** portable patterns mean what they mean in ECMA-262. Go rewrites the tokens whose meaning differs in RE2.
- **[ADR-0014](0014-koopla-init-finders-schemas-and-re-runs.md):** init's finders, its schema rules, the merge and who owns each part of `koopla.json`, the AGENTS.md block, the session order and the flags. It rejected "running the app's code to read its schemas" for TypeScript, because the compiler can read the types without running anything.
- **[ADR-0001](0001-monorepo-layout-and-toolchain.md) §1:** "Adding any other top-level folder needs an update to this ADR." This ADR's commit updates it.
- **[ADR-0018](0018-example-apps-and-the-end-to-end-test.md):** the example apps and the end-to-end test. The shop publishes `order.paid`, and `examples/rules/invoice-on-order.yaml` calls `invoicer.create_invoice`.

**What the artboards show.** The Docs artboard (`design/source/Docs.dc.html`) has a Python tab in "Add the SDK", `pip install koopla`, and "Python 3.11+ for your apps":

```python
from koopla import Koopla
from .schemas import OrderPaid, RefundInput

app = Koopla(name="shop")

# events this app publishes
app.event("order.paid", OrderPaid)

# actions other apps can call
@app.action("refund_order", RefundInput)
def refund_order(input):
    return refunds.create(input)

app.connect()  # uses KOOPLA_TOKEN
```

`design/specs/site-docs.md` dropped the Python tabs until an SDK existed. The sample runs as it is under this ADR (§2).

**What differs from JavaScript.** Four things shape this ADR:

1. **Types exist at run time.** Pydantic turns a type hint into a parser and into a JSON Schema. `koopla.json` still stays the contract: `koopla pair` publishes it before the app runs, and one version must mean one document (ADR-0011 §2).
2. **There are two worlds.** FastAPI is async (ASGI). Flask, Django views and plain scripts are sync (WSGI or none). A WSGI worker has no event loop between requests, but the heartbeat and a WebSocket session must keep running.
3. **Python tools import the app's modules:** pytest, `fastapi dev`, `flask run`, Alembic, and init's scanner (§12). The artboard calls `app.connect()` at module level. So importing an app must never fail, or block, because a hub is down or a token is missing.
4. **The CLI is TypeScript.** It can't read Python types. Only Python can, and only by importing the app.

**Not decided here:** publishing to PyPI (BORG-473, BORG-419); `koopla test`'s drift check for Python projects; `koopla init` detecting a Python desktop app; database-write event finders for SQLAlchemy or SQLModel; integrations for Django, Litestar or aiohttp; a standalone CLI binary.

## Decision

### 1. What changes, by package

```text
pyproject.toml              new: the uv workspace root (virtual), ruff, mypy, pytest and import-linter settings, dev tools (§11)
uv.lock, .python-version    new: one lockfile; Python 3.14 for development and CI
spec/
├── pyproject.toml          new: koopla-spec, Apache-2.0. The wheel carries the spec's JSON files and fixtures (§10)
└── python/koopla_spec/     new: the Python checker, call signatures and runner (§10)
sdk-py/                     new top-level folder: koopla, MIT (§2 to §9)
cli/
├── python/koopla_scan/     new: init's scanner, run in the app's Python (§12). Shipped in the npm package
└── src/                    manifest/: Python projects and the scan's candidates; commands/init: the Python session (§12)
examples/invoicer-py/       new: the FastAPI invoicer (§13)
e2e/test/python.test.ts     new: the second "done when" (§13)
design/specs/cli-init.md    the Designer's copy for Python projects (§12, §15)
site/                       the quickstart's Python tabs come back (§15)
```

No spec document, fixture or hub code changes. The Go and TypeScript checkers don't change.

### 2. The API at a glance

The artboard's sample works as it is. The FastAPI invoicer (§13) shows the rest:

```python
# invoicer/actions.py
from koopla import Call, Koopla
from .invoices import CreateInvoiceInput, Invoice, invoices

app = Koopla(name="invoicer")

@app.action("create_invoice")
def create_invoice(input: CreateInvoiceInput, call: Call) -> Invoice:
    return invoices.create(input, call.id)

# invoicer/main.py
from fastapi import FastAPI
from koopla.fastapi import router

api = FastAPI(lifespan=...)          # the lifespan calls app.connect() and app.close()
api.include_router(router(app))      # POST /koopla

# Flask:  flask_app.register_blueprint(blueprint(app))    from koopla.flask
# anywhere sync:   order_paid.publish(OrderPaid(...))
# anywhere async:  await order_paid.apublish(OrderPaid(...))
```

**What `koopla` exports** (`koopla/__init__.py`, and nothing else):

```python
class Koopla:
    def __init__(self, *, name: str,                     # the app id: koopla.json's "app"
                 manifest: Mapping[str, object] | None = None,  # default: ./koopla.json, read on connect
                 hub: str | None = None,                 # default: KOOPLA_HUB, then http://localhost:7400
                 token: str | None = None,               # default: KOOPLA_TOKEN
                 url: str | None = None,                 # default: KOOPLA_APP_URL; http manifests only
                 logger: logging.Logger | None = None) -> None   # default: logging.getLogger("koopla")
    name: str
    def action(self, name: str, input: type[Any] | None = None) -> Callable[[F], F]   # a decorator
    def event(self, name: str, payload: type[T]) -> Event[T]
    def publish(self, event: str, payload: object) -> EventReceipt
    async def apublish(self, event: str, payload: object) -> EventReceipt
    def connect(self) -> None                            # starts connecting and returns at once (§4)
    def close(self) -> None
    def serve(self, body: bytes, headers: Mapping[str, str]) -> Answer          # §6
    async def aserve(self, body: bytes, headers: Mapping[str, str]) -> Answer
    connection: ConnectionState                          # read-only
    def on_connection(self, listener: Callable[[ConnectionState, KooplaError | None], None]) -> Callable[[], None]
    actions: Mapping[str, Action]                        # read-only: what the code declares, for tools and tests
    events: Mapping[str, Event[Any]]

class Event(Generic[T]):  name: str; payload: type[T]; def publish(self, payload: T) -> EventReceipt; async def apublish(...)
class Action:             name: str; input: type[Any]; output: object | None; handler: Callable[..., object]
class Call:               id: str; attempt: int; rule: str | None; event: str | None     # frozen
class Answer:             status: int; headers: Mapping[str, str]; body: bytes            # frozen
class EventReceipt:       id: str; received_at: datetime                                   # frozen
ConnectionState = Literal["idle", "connecting", "online", "offline", "closed"]
class ActionError(Exception): ...        # (code, message, data=None): §9
class KooplaError(Exception): ...        # and its subclasses: §9
Problem, Mismatch, KooplaErrorCode, __version__
```

`koopla.fastapi` exports `router(app, path="/koopla")`, and `koopla.flask` exports `blueprint(app, path="/koopla")` (§6).

**Sync and async.** A method that waits for the network has a sync form and an async form with an `a` prefix, as the standard library's `close` and `aclose` do: `publish` and `apublish`, `serve` and `aserve`. A method that doesn't wait has one form: `connect`, `close`, `action`, `event`, `on_connection`. Sync code calls the plain names, and async code awaits the `a` names. Both forms run the same code (§5).

How it maps to `@koopla/sdk`:

| `@koopla/sdk`                                  | `koopla`                                                    | Why                                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `koopla({ name })`                             | `Koopla(name=…)`                                            | The artboard. A class is how Python names a thing you make                                             |
| `app.action(name, schema, handler)`            | `@app.action(name)` or `@app.action(name, Input)`           | A decorator is Python's way to register a function. The input type comes from the hint or the argument |
| `app.event(name, schema)` → `Event`            | the same, with a type                                       |                                                                                                        |
| `await app.publish(…)`                         | `app.publish(…)` or `await app.apublish(…)`                 | Sync and async (above)                                                                                 |
| `await app.connect()` settles on the first try | `app.connect()` returns at once; the result is `connection` | Importing an app must never fail or block (Context 3). §4                                              |
| `app.fetch(request)`, `expressHandler(app)`    | `app.serve` and `aserve`; `router(app)`, `blueprint(app)`   | Python has no one request type, so the core takes bytes and headers (§6)                               |
| `call.signal`                                  | none: an async handler is cancelled                         | Cancellation is how Python stops work (§5)                                                             |
| `VERSION`                                      | `__version__`                                               | Python's convention                                                                                    |

- **Handlers** take `(input)` or `(input, call)`, and may be `def` or `async def`. They return a value, which is sent as JSON, and `None` becomes `null`.
- **Everything is declared before connecting starts.** Declaring later, or twice, raises `DeclarationError`, as in ADR-0011 §1.
- **`Koopla()` never raises for a missing environment variable,** and never touches the network. Nor does `connect()` (§4).
- **The decorator returns the function unchanged,** so a handler stays callable in the app's own tests.
- **`actions` and `events` are public** because init's scanner reads them (§12). They are read-only views of the declarations, and add nothing an app can change.

### 3. Schemas: type hints in code, the contract in `koopla.json`

The three jobs of ADR-0011 §2 keep their homes:

| Job                               | Where                                                                | When       |
| --------------------------------- | -------------------------------------------------------------------- | ---------- |
| Python types → JSON Schema        | `koopla init`'s scanner, with Pydantic's generator, normalised (§12) | build time |
| The contract other apps rely on   | `koopla.json`, in git                                                | always     |
| Typing and parsing values in code | a Pydantic `TypeAdapter` for each declared type                      | run time   |

**The SDK never builds a schema or a manifest from code,** even though it could. `koopla pair` publishes `koopla.json` before the app runs, so a second document built at run time would be a second document for one version (ADR-0005's `409 version_conflict`).

**Types in code.** An action's input type is the `input` argument of `@app.action`, or else the annotation of the handler's first parameter. With neither, or with both naming different types, `@app.action` raises `DeclarationError`. An event's payload type is `app.event`'s second argument. The output type is the handler's return annotation, which may be missing.

- Any type Pydantic validates works: a `BaseModel`, a dataclass, a `TypedDict`, `list[...]`, `Literal[...]`, `Annotated[..., Field(...)]`. The SDK builds one `TypeAdapter` per type when it is declared. A type Pydantic can't validate raises `DeclarationError` there, with Pydantic's message: that is the Python form of ADR-0011's "a value without `~standard`".
- **Pydantic 2 is a dependency.** Python has no Standard Schema, and Pydantic is what FastAPI apps already use and what turns a type hint into a parser. Dataclasses and `TypedDict`s need no Pydantic code in the app.

**Checking values**, as ADR-0011 §2's table, with `koopla_spec`'s checker (§10):

| Value         | Order                                                                                                                            | Contract fails                                                | Code type fails                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| action input  | contract, then `validate_python`. The handler gets the parsed value, such as a model instance                                    | `-32602`, with the problems                                   | `-32602`, with the problems, and a warning that the code disagrees with the contract |
| action output | `dump_python(mode="json", by_alias=True)` with the return type's adapter, or `to_jsonable_python` without one; then the contract | sent anyway, with a warning. The hub records `output_invalid` | `-32603` when it can't be turned into JSON                                           |
| event payload | `validate_python`, then `dump_python(mode="json", by_alias=True)`, then the contract                                             | `PayloadInvalidError`, and nothing is sent                    | `PayloadInvalidError`, and nothing is sent                                           |

- **Aliases are the wire's names.** Values are validated and dumped by alias, so a model with `alias_generator=to_camel` reads and writes `billTo` while the code says `bill_to`. Init writes schemas by alias too (§12), so code, contract and wire agree.
- **A Pydantic `ValidationError` becomes problems** with code `schema`, a JSON Pointer built from each error's `loc`, and its `msg`.
- **Names must agree,** and **schemas are not compared,** exactly as ADR-0011 §2: on connect, the declared names must equal `koopla.json`'s, or `ManifestMismatchError`. Drift between the code's types and `koopla.json` shows as warnings per value, and init's diff catches it before a deploy.

### 4. Configuration and connecting

**Configuration** is ADR-0011 §3's table, with Python's types: `name`, `manifest`, `hub`/`KOOPLA_HUB`, `token`/`KOOPLA_TOKEN`, `url`/`KOOPLA_APP_URL` and `logger`. The environment is read once, in `Koopla()`. The SDK never reads `.env` files: `uv run --env-file .env.local`, `python-dotenv` or the platform loads them. Without `manifest`, `koopla.json` is read from the working directory on connect, and `koopla.yaml` alone is a `ConfigError`.

**`connect()` starts connecting and returns at once.** It never raises for the hub or the configuration, so the artboard's module-level `app.connect()` is safe in every tool that imports the app. What happens is ADR-0011 §4's steps, and ADR-0031 §7's for a `websocket` app, run on the SDK's I/O thread (§5):

1. Lock the declarations. Load and check `koopla.json` with `koopla_spec`. Match `app` and the names.
2. Publish the manifest, with `transport.url` replaced when `url` is set and the manifest is `http`.
3. `http`: fetch the call keys and start the heartbeat every 30 seconds. `websocket`: open the session (§7).

- **The result is `connection`,** with the states and listeners of ADR-0031 §7. A failed attempt logs one warning with the typed error, and `on_connection` listeners receive it. A fatal error (`ConfigError`, `ManifestInvalidError`, `ManifestMismatchError`, `VersionConflictError`, `UnauthenticatedError`, `ForbiddenError`) moves to `closed` and logs at error level.
- **An `http` app connects lazily.** A call or a publish connects when the app isn't connected, as ADR-0011 §4 says, and its typed error is what `publish` raises or what the call's `503 not_connected` carries. So `connect()` is optional for an `http` app: it makes the app show online before its first call.
- **A `websocket` app keeps trying** with ADR-0031's backoff until `close()`.
- **Hub requests time out after 10 seconds,** as `HubUnreachableError`. Heartbeat failures are logged, never raised, with ADR-0011 §4's handling of `401` and `404`.
- **`close()`** stops the heartbeat or the session, marks the app `closed`, and returns without waiting for handlers.

### 5. Where code runs: the SDK's I/O thread

The SDK does its own I/O on **one daemon thread with its own asyncio loop**, named `koopla-io`. It starts on the first `connect()`, call or publish, never because `koopla` was imported or a `Koopla` was made. The hub client, the heartbeat, the WebSocket session, the backoff and the connection state live there, and only code on that loop changes them.

- **Why one thread for both worlds.** A Flask worker has no loop to run a heartbeat or a socket between requests, so sync apps need a thread anyway. Using the same thread for async apps gives one code path for every I/O operation, one set of timers to test, and state that only one loop touches. `apublish` hands its coroutine to the I/O loop and awaits it with `asyncio.wrap_future`; `publish` waits on the same future. A hop between threads costs microseconds next to a request to the hub.
- **The replay cache** is the one structure that request threads touch. It sits behind a lock.

**Where handlers run:**

| The call arrives through            | An `async def` handler                                                                       | A `def` handler                               |
| ----------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `aserve` (FastAPI)                  | awaited in the request's task                                                                | `asyncio.to_thread`, so the loop never blocks |
| `serve` (Flask, any sync framework) | on the I/O loop; the request thread waits                                                    | in the request thread                         |
| the WebSocket session               | on the loop that was running where `connect()` was called, if any; otherwise on the I/O loop | in a worker thread of the I/O loop            |

So an async handler that uses an `asyncpg` pool or an `httpx.AsyncClient` made on the app's own loop runs on that loop. When the call can't be answered any more, because its session closed or `close()` ran, an async handler's task is cancelled. A sync handler runs to its end, and its answer is dropped with a warning, as ADR-0031 §7 says.

- **A sync method called on the I/O thread** (a `publish` from an async handler running there) raises `RuntimeError` that says to use `apublish`, because waiting there would deadlock.
- **A sync method called while an event loop runs in the same thread** (a `publish` in an `async def` FastAPI route) works, and logs one warning per process that it blocks the loop and `apublish` doesn't.
- **After `fork()`,** registered with `os.register_at_fork`, the child starts with no thread, no connection and an empty replay cache, and connects again on its first call or publish. So `gunicorn --preload` works.

### 6. Serving calls: the core and the integrations

**The core is `serve(body, headers) -> Answer`** and its twin `aserve`. They take the raw bytes and the request's headers (looked up without regard to case) and run ADR-0011 §5's steps 2 to 11, with its answers, statuses and problem codes: the app is connected or connects now (`503 not_connected`); at most 1 MiB (`413`); the signature verifies with `koopla_spec.callsig.verify` and the app id as the endpoint (`401 signature_invalid`, with the `VerifyCode` as `reason`), with keys fetched again at most once a minute; then the call (§5's handler rules), as `_call.py` runs it for both transports: JSON, `check_call`, the replay cache (`409 call_replayed`), the action (`-32601`), the input (§3), the handler and the output.

- **Step 1, the method, is the framework's.** Each integration registers `POST` only, and the framework answers anything else with `405` and `Allow`.
- **JSON is parsed and written as JavaScript does.** `NaN` and `Infinity` are refused when reading, and a result that holds them is `-32603`. Answers are compact UTF-8 JSON.
- **The same rules hold:** `ActionError` gives its code, message and data; anything else is `-32603` and never carries the exception's text; logs never contain a body; problems sent are only codes `problem-codes.json` lists for apps.

**FastAPI: `koopla.fastapi.router(app, path="/koopla") -> APIRouter`.** One `POST` route, named `koopla`, with `include_in_schema=False`, so it stays out of the app's OpenAPI document. It reads `request.stream()` and stops after 1 MiB and one byte, then awaits `aserve` and returns a `Response` with the answer's status, headers and body. Mount it with `api.include_router(router(app))`.

**Flask: `koopla.flask.blueprint(app, path="/koopla") -> Blueprint`.** One `POST` view in a blueprint named `koopla`. It reads at most 1 MiB and one byte from `request.stream`, calls `serve`, and returns a `Response`. Mount it with `flask_app.register_blueprint(blueprint(app))`.

- **No body-consumed error.** Starlette and Werkzeug keep the raw body when something else reads it first, so ADR-0011's `BodyConsumedError` has no Python form.
- **The integrations depend on nothing of their frameworks at install time.** `koopla.fastapi` imports `fastapi` and `koopla.flask` imports `flask` when they are imported, and an app that uses one already has it. They support FastAPI 0.100 or later (Pydantic 2) and Flask 3 or later.
- **Other frameworks call `serve` or `aserve`** from a `POST` view in a few lines, as the docs page shows for Django. No more integrations come in this issue.

### 7. The WebSocket transport

A `koopla.json` with `"transport": { "kind": "websocket" }` makes a `websocket` app, with ADR-0031 §2's binding and §7's behaviour, through the `websockets` library (asyncio client, 14 or later):

- `connect(url, additional_headers={"Authorization": ...}, subprotocols=["koopla.v1"], max_size=1 MiB, ping_interval=None)`. The library's protocol pings are off: ADR-0031 rejected a second keep-alive, and the app's JSON-RPC `ping` every 30 seconds is the binding's.
- A ping without its answer for 10 seconds closes and reconnects. The backoff is 1 second, doubling to 60, times a random 0.5 to 1, reset once a session has answered a ping.
- Each call frame runs through `_call.py`, its answer goes on the session it came on, several calls can be in flight, and a replayed `(id, attempt)` is dropped with a warning.
- Close codes map to states and errors as ADR-0031 §2's table.
- **A refused handshake** maps its problem as the publish does. Unlike a browser, the Python client can read the status and body, so `401` and `403` stop the retries straight away.
- `url` and `KOOPLA_APP_URL` are ignored with one warning. No call keys are fetched and no heartbeat is sent.

### 8. Publishing events

`app.publish(event, payload)`, `app.apublish(...)`, `Event.publish(payload)` and `Event.apublish(payload)` run ADR-0011 §6's steps: the event is declared (`DeclarationError`); the app is connected or connects now; the payload passes the code's type and then the contract (§3), or `PayloadInvalidError` and nothing is sent; then `POST /api/v1/apps/{app}/events` with `{ "event", "payload" }`. The hub's `202` becomes an `EventReceipt`. One attempt and no queue in the SDK. The hub's `422 event_invalid` becomes a `PayloadInvalidError` with its problems and the event's `id`.

### 9. Errors

Every error the SDK raises for the hub, the configuration or a declaration is a `KooplaError` with a `code` from a closed `Literal`, as ADR-0011 §7's table, with the same classes and codes: `ConfigError` (`setting`), `DeclarationError` (`declared`), `ManifestInvalidError` (`problems`), `ManifestMismatchError` (`mismatches`), `VersionConflictError` (`app`, `version`), `UnauthenticatedError`, `ForbiddenError` (`scope`), `HubUnreachableError` (`hub`, `status`, and the cause as `__cause__`), `HubError` (`status`, `problem`) and `PayloadInvalidError` (`event`, `problems`, `id`).

- Callers branch with `except` on the class or on `error.code`. Messages are for people.
- The hub's problems map by their `code`, never by status or text. An unknown code is a `HubError`.
- `ActionError(code, message, data=None)` is not a `KooplaError`. It raises `ValueError` for a code that isn't an `int`, or that sits in -32768 to -32000 and isn't one of spec §7's five.
- `Problem` is `koopla_spec`'s. `Mismatch` is a frozen dataclass: `kind`, `name` and `missing_from` (`"code"` or `"koopla.json"`).
- Attribute names are snake_case, as Python's are. `EventReceipt` and the hub API shapes the SDK reads are checked against `hub-api.schema.json` by a test, field by field, so they can't drift from the spec.

### 10. `koopla-spec`: the Python checker, signatures and runner in `spec/`

ADR-0004 §4 puts each language's checker in `spec/`, next to the schemas. Python follows: `spec/` becomes one Go package tree, one npm package and one Python distribution over the same files.

```text
spec/
├── pyproject.toml           koopla-spec, Apache-2.0, built with hatchling
└── python/
    ├── koopla_spec/
    │   ├── __init__.py      the spec's files: schemas, manifest messages, problem codes, fixtures
    │   ├── validate.py      the checker: the same functions as @koopla/spec/validate, in snake_case
    │   ├── callsig.py       sign and verify: Standard Webhooks v2a with Ed25519 (ADR-0009 §8)
    │   ├── conformance.py   the runner: test support, never imported by production code
    │   └── _problems.py, _keywords.py, _checks.py, _pattern.py, _messages.py, _pointer.py
    └── tests/
```

- **The files come with the package, not as copies.** `spec/pyproject.toml` sits at `spec/`'s root, so hatchling's `force-include` maps `manifest.schema.json`, `call.schema.json`, `event.schema.json`, `rule.schema.json`, `hub-api.schema.json`, `manifest.messages.json`, `problem-codes.json` and `fixtures/` into the wheel, and the sdist keeps them. The package reads them with `importlib.resources`. Checked while writing this ADR: an editable install doesn't see force-included files, so the workspace installs `koopla-spec` with `editable = false`, and `[tool.uv] cache-keys` over `*.json`, `fixtures/**` and `python/**/*.py` rebuild it whenever one changes. `uv run` is then always current, with no build step to forget.
- **`validate.py`** offers `check_manifest(doc) -> CheckedManifest`, which raises `InvalidError` with `problems`; `check_call`, `check_event`, `check_rule` and `check_hub_api`, which return a list of `Problem`; `CheckedManifest.check(schema, value)`; `action_input`, `action_output` and `event_payload`; `UnknownSchemaError` and `UnknownDefinitionError`. Values are parsed Python JSON values.
- **The validator** is `jsonschema` (python-jsonschema, MIT) with `Draft202012Validator` and no format checker, so `format` stays an annotation. It is imported only in `validate.py`, `_keywords.py` and `_problems.py` (import-linter, §11). `_keywords.py` replaces six of its keywords: `pattern` and `patternProperties` (below), `additionalProperties`, `unevaluatedProperties` and `propertyNames`, which give one error per member at the member, `properties`, whose false member schema python-jsonschema reports without the member, and `required`, which names the member. Messages are Ajv's words and never quote the value, which may be a payload. python-jsonschema switches to its stock class at any subschema with `$schema`, so the registry holds the spec's schemas and the 2020-12 meta-schemas (from `jsonschema-specifications`, a declared dependency) without it. `_problems.py` turns its errors into problems by ADR-0004 §1's rules: one problem per failing keyword; the keywords inside `anyOf`, `oneOf` and `not` from each error's `context`; `additionalProperties`, `unevaluatedProperties` and `propertyNames` split into one problem per member, at the member; plain messages from `manifest.messages.json`.
- **Patterns.** `_pattern.py` parses the portable syntax with the same steps as `pattern.go` and `pattern.ts`, and compiles its Python `re` equivalent, rewriting the tokens whose meaning differs from ECMA-262: `.` becomes `[^\n\r  ]`; `\d`, `\w` and their negations become ASCII classes; `\s` and `\S` become ECMA's explicit classes; `$` becomes `\Z`, because Python's `$` also matches before a final newline; and `\p{…}` and `\P{…}` become classes of ranges built from `unicodedata`, which `re` lacks. The ranges come from one pass over every code point, about 0.18 seconds once per process (measured on Python 3.11 and 3.14), done only when a pattern uses `\p`. The checker's `pattern` and `patternProperties` keywords use these compiled patterns, never `re.search` on the raw string.
- **Signatures** use `cryptography`'s Ed25519 (Apache-2.0 or BSD). `sign` is for the SDK's fake hub; the hub signs in Go. `standardwebhooks` is a dev dependency only, for the test that checks every signature fixture with the official library, as in TypeScript.
- **The runner** follows `@koopla/spec/conformance`, with sync callables: a `Subject` dataclass with optional `manifest`, `call`, `payload`, `event`, `rule`, `sign` and `verify` callables, which return problems (or a verify result); `conformance_cases(subject) -> list[ConformanceCase]`, each with a `name` (the fixture's path, the same in all three languages) and a `check()`; and `checker`, the subject backed by `validate.py`. A test is `@pytest.mark.parametrize("case", conformance_cases(subject), ids=lambda c: c.name)`. It checks the fixture tree and each fixture's own form as the TypeScript runner does. The `compat/`, `mappings/` and `mcp/` fixtures stay Go's: Python checks only that the subject's manifest and rule checks accept what they hold, and leaves their finer form (finding order, version bumps, skip codes) to the Go and TypeScript runners.
- **Three checkers agree.** `spec/python/tests` reads `spec/testdata/plain-messages.json` and `patterns.json`, as the Go and TypeScript tests do, so the Python checker can't drift from the other two.

### 11. Packaging and tooling

**One uv workspace,** beside the pnpm workspace and the Go module:

| Member                 | Distribution               | Licence    | Published?                                      |
| ---------------------- | -------------------------- | ---------- | ----------------------------------------------- |
| `spec`                 | `koopla-spec`              | Apache-2.0 | yes, by the release pipeline (ADR-0029 §14)     |
| `sdk-py`               | `koopla`                   | MIT        | yes, by the release pipeline (ADR-0029 §14)     |
| `cli/python`           | `koopla-scan`              | MIT        | never: it ships inside the `koopla` npm package |
| `examples/invoicer-py` | `koopla-examples-invoicer` | MIT        | never                                           |

- **Every distribution carries the classifier `Private :: Do Not Upload`,** which PyPI refuses, until the release pipeline turns publishing on. That is the Python form of `"private": true` (ADR-0001 §3). _(Amended: ADR-0029 §14 turned it on, so `koopla-spec` and `koopla` dropped the classifier. The others keep it.)_
- **Python 3.11 or later** (`requires-python = ">=3.11"`), as the Docs artboard says. 3.10 reached end of life in October 2026. `.python-version` pins 3.14 for development and CI, and uv installs it, so `make` needs no system Python.
- **uv** is pinned with `[tool.uv] required-version` in the root `pyproject.toml`, and CI's `astral-sh/setup-uv` (pinned by SHA) reads it. `uv.lock` is committed, and `make install` runs `uv sync --all-packages --frozen`.
- **Runtime dependencies are ranges,** because `koopla` and `koopla-spec` are libraries: `koopla-spec` needs `jsonschema>=4.23,<5`, `jsonschema-specifications>=2023.12` and `cryptography>=42`; `koopla` needs `koopla-spec`, `pydantic>=2.9,<3`, `httpx>=0.27,<1` and `websockets>=14`. Pydantic's floor is 2.9 because that is the oldest the FastAPI the tests use takes, so it is the oldest the lowest-direct run can test. Dev tools are pinned exactly, in the root `[dependency-groups]`.
- **Packages use the `src/` layout** (`sdk-py/src/koopla/`) and ship `py.typed`. Wheels build with `uv build` into `build/python/`, which is gitignored, so they never land in `spec/dist/`, which npm publishes.

**The SDK's modules:**

```text
sdk-py/src/koopla/
├── __init__.py     the public API, and nothing else: re-exports
├── _app.py         Koopla: declarations, the connection state machine, publish. Wires the rest
├── _config.py      options and environment → Config. Pure
├── _manifest.py    loads and checks koopla.json, applies the URL, matches the declarations
├── _types.py       types → TypeAdapters; parse and dump by alias; ValidationError → problems
├── _call.py        one call, for both transports: ADR-0011 §5's steps 5 to 11
├── _serve.py       serve and aserve: steps 2 to 4, then _call
├── _replay.py      the replay cache, behind a lock
├── _hub.py         the hub's HTTP API with httpx: manifests, call keys, heartbeat, events; problems → errors
├── _socket.py      one WebSocket session with websockets: open, frames, pings, close codes
├── _runtime.py     the koopla-io thread and loop, where handlers run (§5), fork
├── _errors.py      KooplaError and its subclasses, ActionError
├── fastapi.py      koopla.fastapi
└── flask.py        koopla.flask
```

**Linting, typing and tests,** strict as the rest of the repo:

| Tool                     | Settings                                                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ruff check`             | `select = ["ALL"]`, minus the few rules that conflict with the formatter or with each other, each ignore with a comment. A `# noqa: <rule>` names one rule and gives a reason, as `//nolint` and `eslint-disable` do |
| `ruff format`            | the formatter, the Prettier of Python. `make fmt` runs it                                                                                                                                                            |
| `mypy --strict`          | over all four members, with Pydantic's mypy plugin                                                                                                                                                                   |
| `lint-imports`           | import-linter, the depguard of Python (below)                                                                                                                                                                        |
| `pytest`                 | with anyio's plugin on the asyncio backend, which httpx already brings. Warnings are errors                                                                                                                          |
| `scripts/check-todos.sh` | already covers every tracked file                                                                                                                                                                                    |

**Import rules,** enforced by import-linter:

- `koopla_spec` imports nothing else in the repo. Only `koopla_spec.validate`, `koopla_spec._keywords` and `koopla_spec._problems` import `jsonschema`, and only `koopla_spec.callsig` imports `cryptography`. Only tests import `koopla_spec.conformance`.
- In `koopla`, only `_hub` imports `httpx`, only `_socket` imports `websockets`, only `fastapi.py` imports `fastapi` or `starlette`, and only `flask.py` imports `flask` or `werkzeug`. The internal modules are layered as the tree reads: `_app` above `_serve`, `_socket`, `_hub`, `_manifest` and `_runtime`; those above `_call`; `_call` above `_types` and `_replay`; `_config` and `_errors` at the bottom. The integrations import only the public `koopla` and `_serve`'s body limit.
- `koopla_scan` imports only the public `koopla`, never `koopla._*`.
- Examples import `koopla` and their frameworks only.

**Make and CI.**

| Target             | Adds                                                                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make install`     | `uv sync --all-packages --frozen`                                                                                                                     |
| `make build`       | `uv build` of `koopla-spec` and `koopla` into `build/python/`, and a smoke test that installs both wheels in a fresh environment and checks a fixture |
| `make test`        | `pytest` over the four members, without conformance                                                                                                   |
| `make conformance` | the conformance tests of `koopla-spec` and `koopla`                                                                                                   |
| `make lint`        | `ruff check`, `ruff format --check`, `mypy`, `lint-imports`                                                                                           |
| `make fmt`         | `ruff format` and `ruff check --fix`                                                                                                                  |
| `make e2e`         | `e2e/test/python.test.ts` (§13)                                                                                                                       |

- `.github/actions/setup` installs uv before `make install`. The existing jobs then run Python too, with no new job.
- **One more matrix entry,** as for Node 22 (ADR-0011 §8): the `test` and `conformance` jobs run `koopla-spec`'s and `koopla`'s tests on Python 3.11 with `--resolution lowest-direct`, so the ranges' lower bounds are tested and not just declared.
- CONTRIBUTING.md lists uv as a prerequisite.

### 12. `koopla init` for Python projects

Everything after the scan stays as ADR-0014 decided: the offers and their defaults, the names, the questions and flags, the merge and who owns each part of `koopla.json`, the plan, the atomic write, the AGENTS.md block's markers and the Next block. Python adds three things: detecting the project, a scan that runs in the app's Python, and the install command.

`koopla pair`, `koopla rules` and `koopla test`'s contract check need no change for Python apps: they read `koopla.json` and `.env.local`, never the code.

**Detecting a Python project** (`manifest/project.ts`, still without running anything):

- A folder is a Python project when it has `pyproject.toml`, `requirements.txt`, `setup.py` or `Pipfile`, and no `package.json`. When it has both, it is a JavaScript project if a JavaScript framework applies, and a Python project if only a Python framework does.
- **Frameworks** come from the declared dependencies: `[project].dependencies`, `[tool.poetry.dependencies]` and `requirements*.txt`, with names compared as PEP 503 says and extras ignored. `fastapi` is FastAPI and `flask` is Flask. The version is the locked one from `uv.lock`, `poetry.lock` or `pdm.lock`, or else the requirement.
- **The package manager:** `uv.lock` means uv, `poetry.lock` or `[tool.poetry]` means Poetry, `pdm.lock` means PDM, walking up to the repository's top as ADR-0014 does for lockfiles. Otherwise pip.
- **The first run's values:** `app` from `[project].name`, made to fit the spec's app id as ADR-0014 §7 does; `version` from `[project].version` when it is semver, and `0.1.0` otherwise; `transport` `http`, at `http://localhost:8000/koopla` for FastAPI (uvicorn's port) and `http://localhost:5000/koopla` for Flask.
- The CLI reads TOML with `smol-toml` (MIT), a new runtime dependency.

**The scan runs in the app's Python,** because only Python can read Python types. `cli/python/koopla_scan/` is a small Python package that ships in the CLI's npm package. `commands/init` runs it through `ctx.exec`, as ADR-0014 runs the package manager, so `manifest/` still runs no process.

- **The interpreter:** `$VIRTUAL_ENV`'s Python, else a `.venv/` or `venv/` in the app root or a folder above it up to the repository's top, else `python3` on `PATH`. Init never runs `uv run` or `poetry run`, which may install packages. It needs Python 3.11 or later.
- **The child's environment** has no `KOOPLA_*` variables, so an app that calls `app.connect()` at import can't reach a hub during a scan (§4). The scanner puts the app root, and `src/` when the target is under it, first on `sys.path`, as `fastapi dev` does.
- **Finding the app object.** The scanner reads every `.py` file under the root with `ast`, without running it, skipping virtual environments, tests and hidden folders. It looks for a module-level `X = FastAPI(…)` or `X = Flask(…)`, or a Flask factory `create_app` or `make_app`. One found is the target. More than one is ambiguous, and `--target <module:attr>` picks. Then it imports the target, which loads the routes and the SDK's declarations as the server would.
- **Running the app's code** is what ADR-0014 rejected for TypeScript, where the compiler can read types without it. In Python it is the only way, and it is what `fastapi dev`, `flask run` and every OpenAPI export already do. An import that raises stops init with the exception's type and message (below).
- **The output** is one JSON document on stdout, described by `cli/python/scan.schema.json`. The scanner's tests check every output against it, and `manifest/python.ts` checks it before use. It holds the Python and framework versions, the target, the candidates with their schemas already built, the shared `schemas` and the gaps. The CLI turns them into ADR-0014's candidates and entries: route names come from the same `names.ts` (the scanner gives the method and the path with `{param}`s), and `suggested`, duplicates and origins follow ADR-0014 §2.

**The scanner's finders:**

| Finder           | Applies when                                           | Finds                                                                                                                   | Input                                                                                                                                                      | Output or payload                                                |
| ---------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `sdk`            | `koopla` imports, and a `Koopla` is in a loaded module | each `Koopla`'s `actions` and `events` (§2). More than one `Koopla` is an error                                         | the action's input type                                                                                                                                    | the return annotation; for events, the payload type              |
| `fastapi-routes` | FastAPI                                                | each `APIRoute`'s `GET`, `POST`, `PUT`, `PATCH` and `DELETE`, except the SDK's route (named `koopla`) and webhook paths | the route's path and query parameters and its body, as FastAPI resolved them (`route.dependant`), as one object. One model body spreads its fields into it | `response_model`, which FastAPI takes from the return annotation |
| `flask-routes`   | Flask                                                  | each rule's methods except `HEAD` and `OPTIONS`, except `static`, the SDK's blueprint and webhook paths                 | path parameters by converter (`int` is an integer, `float` a number, `uuid` a string with `format`, others strings), and the body as a gap                 | the view's return annotation, or a gap                           |

Origins carry the file and line from `inspect`. An event's line is its `app.event` call, which the scanner finds in the module's AST.

**Building schemas.** One pass of Pydantic's JSON Schema generator over every type the scan needs, in `validation` mode for inputs and `serialization` mode for outputs and payloads, by alias, then normalised so the output fits spec §5 and doesn't change with Pydantic's version:

| Pydantic writes                                            | Init writes                                                                                                                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$defs` and `#/$defs/Name`                                 | `schemas` and `#/schemas/Name`                                                                                                                                               |
| a model, dataclass, `TypedDict` or enum in the app's files | an entry under its name, as ADR-0014 §4. A library's type, and the object FastAPI builds for a route's parameters, are inlined. Two types that share a name are both inlined |
| `title` on every field and model                           | left out, unless the code sets one                                                                                                                                           |
| a `const` with `type`, or with `enum: [same]`              | the `const` alone, as TypeScript init writes                                                                                                                                 |
| `discriminator`, an OpenAPI keyword                        | left out; the `oneOf` stays                                                                                                                                                  |
| `Optional[X]` as `anyOf` with `null`; `default`            | kept                                                                                                                                                                         |
| a docstring, `Field(description=…)`                        | `description`                                                                                                                                                                |

**Gaps** are ADR-0014 §4's: `{}` where the type accepts anything (`Any`, `object`), with reason `any`; a type Pydantic can't describe, with the new reason `unsupported`; a missing annotation or a Flask body, with reason `missing`. At the root of an action's input the gap is `{ "type": "object" }`. Each is a `W-SCHEMA-ANY` with its pointer and the line of the handler or model that holds it. Without Pydantic in the app's environment, a Flask app's scan still finds its routes, with every body and output as a gap.

**Adding the SDK:** `uv add koopla`, `poetry add koopla` or `pdm add koopla`, skipped when `koopla` is already a dependency. With pip, init can't record a dependency, so it installs nothing and the Next block shows `pip install koopla` and says to add it to `requirements.txt`. Until BORG-419 publishes it, adding fails as `E-INSTALL-FAILED`, as `@koopla/sdk` did before P3, and `--no-install` skips it.

**The AGENTS.md block** gets a Python version, chosen by the framework found: `Koopla`, `@app.action`, `app.event`, `publish` and `apublish`, and the mount line, `api.include_router(router(app))` or `flask_app.register_blueprint(blueprint(app))`.

**New codes and flags,** whose copy the Designer writes in `design/specs/cli-init.md` before init's build commit:

| Code or flag              | When                                                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `E-PYTHON-ENV` (exit 1)   | No Python 3.11 or later was found, or the app's framework or `koopla` doesn't import in it: its dependencies aren't installed. The why names which, and the try says how to install them               |
| `E-PYTHON-APP` (exit 1)   | The app object can't be loaded: none found, several found, or its import raised. `details.reason` is `not_found`, `ambiguous` or `import_failed`, with the target and the exception's type and message |
| `W-SCHEMA-ANY`            | gains the reason `unsupported`                                                                                                                                                                         |
| `--target <module:attr>`  | names the app object to import                                                                                                                                                                         |
| `E-NO-PACKAGE-JSON`       | keeps its code, because codes are public. Its copy names the Python markers too                                                                                                                        |
| `E-FRAMEWORK-UNSUPPORTED` | lists FastAPI and Flask                                                                                                                                                                                |

The Detected line, the Next block and the AGENTS.md block for Python are also the Designer's.

**Recorded scans.** Init's command tests run on a fake host, so a Python fixture's scan is recorded as JSON in `cli/test/fixtures/python/`, next to the fixture app it came from. A test runs the real scanner on each fixture app and fails when a recording is stale, as `design/` does for the README's captured blocks. A few integration tests run the real scanner through a real `exec`.

### 13. The FastAPI invoicer and the end-to-end test

**`examples/invoicer-py/`** is the Express invoicer in FastAPI:

```text
examples/invoicer-py/
├── AGENTS.md, CLAUDE.md
├── pyproject.toml        koopla-examples-invoicer: koopla (workspace), fastapi, uvicorn, pydantic[email]
├── koopla.json           invoicer@1.2.0, written by koopla init and committed
├── invoicer/
│   ├── invoices.py       CreateInvoiceInput and Invoice (Pydantic, camelCase aliases), and the invoices kept by call id
│   ├── actions.py        app = Koopla(name="invoicer"); create_invoice, idempotent by call.id
│   └── main.py           api = FastAPI(...): the lifespan connects and closes; router(app); GET /invoices
└── tests/
```

- **Its contract is the Express invoicer's in substance:** app `invoicer`, `create_invoice` taking `{ billTo, amount, currency }` with the same constraints, returning the same `Invoice`, `idempotent`. So `examples/rules/invoice-on-order.yaml` applies to it unchanged. Its `koopla.json` is what init writes from its code, so it isn't byte for byte the Express one: the input is `{ "$ref": "#/schemas/CreateInvoiceInput" }`, because a Pydantic model is a named type (§12). One hub holds one document per version, so it replaces the Express invoicer on a hub that has never seen that one.
- `GET /invoices` answers `{ "invoices": [...] }`, newest first, as the Express one does.

**`e2e/test/python.test.ts`, the second "done when",** on real processes, with `src/hub.ts` as it is:

1. Start the hub. Pair the shop and `examples/invoicer-py`, each with `koopla pair` on a copy of its `koopla.json`, and apply `examples/rules`.
2. Start the invoicer with uvicorn from the workspace's environment, on a free port, with `KOOPLA_HUB`, `KOOPLA_TOKEN` and `KOOPLA_APP_URL`. Wait until `GET /invoices` answers and the hub shows `invoicer` online.
3. Start the shop and pay an order. The invoicer's `GET /invoices` lists one invoice for it, and the event's delivery is `delivered` on attempt 1.
4. `koopla init --dry-run --yes --json` in `examples/invoicer-py` reports no change: the committed `koopla.json` is what init writes from the code, and the real scanner ran on a real app.

The test reaches the invoicer only as a process and over HTTP (e2e/AGENTS.md), and runs it without installing anything at run time.

### 14. Conformance and tests

**Conformance,** the first "done when". `make conformance` and CI's `conformance` job run both:

- **`koopla-spec`:** `spec/python/tests/test_conformance.py` runs the runner with `checker` as the subject: manifests, calls, payloads, events, rules (form only), signatures.
- **`koopla`:** `sdk-py/tests/conformance/` uses the SDK's own code from the start, as ADR-0011 §9 and ADR-0031 §10 set for JavaScript:
  - **Manifests:** `_manifest.py`'s check, the step `connect()` runs.
  - **Payloads:** the function serving and publishing use, on the case's manifest.
  - **Calls over HTTP:** each request fixture signed with a test key and sent through `serve`, against a fake hub that serves the key. The subject returns the `-32600`'s `data.problems`, or none.
  - **Calls over WebSocket:** each request fixture sent from the fake hub's socket, with the same subject.
  - **Signatures:** `serve` with the case's keys and clock. A `401` returns `{ ok: false, code: reason }`.
  - **Responses and event messages** stay on the checker, with no marker, as in JavaScript: the SDK writes them and never reads them. Unit tests rebuild each valid response fixture and compare what `serve` sends.

**Tests come first.** Integration tests run against a fake hub in `sdk-py/tests/support/hub.py`: an HTTP and WebSocket server on a free port, in its own thread, with the endpoints the SDK calls, signing with `koopla_spec.callsig.sign`. Time is controlled through an internal clock and random source that tests replace; the public `Koopla()` has no clock option.

| Where             | Tests                                                                                                                                                                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `koopla_spec`     | The conformance run. `plain-messages.json` and `patterns.json`. Each rewritten token, `\p{…}` ranges, `$` before a newline. The problem rules of ADR-0004 §1, one by one. `sign` and `verify` against `standardwebhooks`                                                                                       |
| `_config`         | Each setting: option over environment over default. A bad URL. No error from `Koopla()` with nothing set                                                                                                                                                                                                       |
| `_manifest`       | The manifest fixtures. A missing file; `koopla.yaml` only; each mismatch; `url` replaces `transport.url` only for `http`                                                                                                                                                                                       |
| `_types`          | A model, a dataclass, a `TypedDict`, `from __future__ import annotations`, the input argument against the hint, a type Pydantic can't take. Aliases in and out. `ValidationError` locations as pointers                                                                                                        |
| `_call`, `_serve` | Every row of ADR-0011 §5 except step 1, each `VerifyCode`, the key refetch, a replay, `ActionError` codes, a raised exception whose text isn't sent, `None` → `null`, `NaN` refused, an invalid output sent with one warning and no body logged                                                                |
| `_runtime`        | Where each kind of handler runs (§5's table). A sync call from the I/O thread raises; one from a running loop warns once. A fork resets. The thread starts on the first `connect()`, call or publish, and not on import or `Koopla()`                                                                          |
| `_hub`            | Each problem code to its class; an unknown code; a timeout; a refused connection; a `502` with HTML                                                                                                                                                                                                            |
| `_socket`, `_app` | The handshake's header and subprotocol; a refused handshake's `401`; call frames on their own session; the ping and its timeout; the backoff; each close code; the states and listeners for both kinds; no heartbeat for `websocket`; `connect()` never raises and returns at once; lazy connecting; `close()` |
| integrations      | FastAPI in process through httpx's `ASGITransport` (Starlette 1's `TestClient` warns that it wants `httpx2`), and Flask with its test client: a signed call end to end, 1 MiB and one byte more, `405` from the framework, the route left out of OpenAPI                                                       |
| `quickstart`      | The Docs artboard's Python sample as it is, with Pydantic models and a `koopla.json` for it, against the fake hub                                                                                                                                                                                              |
| `koopla_scan`     | Fixture apps for FastAPI, Flask and the SDK: each finder, discovery (one, none, several, `--target`, a factory), an import that raises, `koopla` missing, each normalisation row, each gap reason, the same output twice, and every output against `scan.schema.json`                                          |
| `cli`             | Python project detection: each marker, framework, lockfile and package manager, and the rule for a folder with both kinds. Init's snapshots on recorded scans: a first run, a re-run, each new error and warning, pip's Next block, the Python AGENTS.md block                                                 |
| `invoicer-py`     | The invoices: de-duplication by call id, newest first                                                                                                                                                                                                                                                          |
| `e2e`             | §13                                                                                                                                                                                                                                                                                                            |

### 15. Delivery

One PR, with this ADR as its first commit, together with ADR-0001's updated layout and pointer lines in ADR-0001 and ADR-0004. The Engineer builds on the same branch, in this order of commits:

1. **Tooling:** the root `pyproject.toml`, `uv.lock`, `.python-version`, the Makefile targets, CI's setup step and matrix entry, `.gitignore`'s `build/`, CONTRIBUTING.md
2. **spec:** `koopla-spec`, its conformance run, and `spec/AGENTS.md` (three checkers)
3. **sdk-py:** the SDK, its integrations, its conformance run, `AGENTS.md` and `CLAUDE.md`, and `sdk-py/LICENSE`
4. **examples and e2e:** `examples/invoicer-py` and `e2e/test/python.test.ts`, steps 1 to 3 of §13
5. **The Designer's copy:** `design/specs/cli-init.md` for Python projects, and `design/specs/site-docs.md` for the quickstart's Python tabs. The Engineer hands the branch to the Designer for this before commit 6
6. **cli:** detection, the scanner, the session, the codes and their snapshots, and step 4 of §13
7. **docs:** the quickstart's Python tabs from the artboard (`pip install koopla`, and "Add the SDK" from `examples/invoicer-py`), a Python section in `web-apps.md` with the FastAPI, Flask and Django mounts; the `AGENTS.md` files of the root, `cli/`, `examples/` and `e2e/`; LICENSING.md; pointer lines in ADR-0003 §4, ADR-0011 §1 and ADR-0014 §1

The Designer reviews init's snapshots and the docs pages before QA merges. The PR's `## Changelog` names the Python SDK, `koopla-spec`, and init for FastAPI and Flask.

## Options considered

**The API**

- **A `koopla()` factory, exactly as in JavaScript.** The artboard writes `Koopla(name="shop")`, and a class is the Python way. Rejected.
- **`app.action(name, Input, handler)`, as in JavaScript.** A decorator is how Python registers a handler, and the artboard uses one. Rejected; the input type may still be passed, as the artboard does.
- **Async names plain and sync names with `_sync`** (`publish` and `publish_sync`). The artboard's `app.connect()` has no `await`, and an un-awaited coroutine does nothing. The standard library's `close` and `aclose` set the other convention. Rejected for the `a` prefix.
- **Two classes, `Koopla` and `AsyncKoopla`,** as httpx and OpenAI's client do. An app's declarations would belong to one world, and every I/O path would be written twice. Rejected.
- **`connect()` that blocks and raises, as JavaScript's `await app.connect()` settles.** At module level, as the artboard puts it, a hub that's down would stop the app from importing, and with it pytest, `fastapi dev` and init's scan. Rejected; `connection` and `on_connection` give the result.
- **`call.signal`, an abort object.** Python cancels async work through `CancelledError`. Rejected.

**Where code runs**

- **The caller's loop for async apps, and a thread only for sync ones.** Two lifecycles for the heartbeat and the socket, and state touched by two loops. Rejected for one I/O thread.
- **A sync core with threads,** and async methods through `to_thread`. A socket with several calls in flight, pings and backoff is simpler as tasks on one loop than as threads with locks. Rejected.

**Schemas**

- **The SDK builds the manifest from type hints,** which Python can. `koopla pair` publishes before the app runs, so there would be two documents for one version. Rejected, as in ADR-0011.
- **No Pydantic: plain type hints with our own parser.** That rebuilds Pydantic's coercion, aliases and errors. Rejected; Pydantic is the de facto standard and FastAPI's base.
- **msgspec or attrs.** Fewer apps use them, and Pydantic already validates dataclasses and `TypedDict`s. Rejected.

**The checker**

- **The SDK checks values only with Pydantic and leaves the contract to the hub.** The conformance suite tests the contract check, and the hub can't tell a developer which field broke at the moment of publishing. Rejected.
- **The checker inside the SDK.** ADR-0004 §4 puts each language's checker in `spec/`, and a third-party Python hub could use `koopla-spec` alone. Rejected.
- **jsonschema-rs** (Rust, fast). A compiled dependency whose regex engine is Rust's, so the pattern rewrite would target a fourth engine. python-jsonschema is pure Python, takes our own `pattern` keyword, and its error `context` maps onto ADR-0004 §1's rules. Speed isn't the limit: the SDK checks one value per call. Rejected.
- **The `regex` module for `\p{…}`.** A compiled dependency for one token. Rejected for ranges from `unicodedata`.
- **Copying the spec's JSON files into the package,** or symlinks. Copies drift, and symlinks break on some checkouts. Rejected for `force-include` with a non-editable workspace install.

**`koopla init`**

- **Parsing Python with `ast` and building schemas without running the app.** That means resolving imports, inheritance, `Field` constraints, `Annotated` and every type Pydantic knows, which is Pydantic re-written. Rejected; the scanner reads only file text to find the target, then imports it.
- **FastAPI's OpenAPI document as the source.** Its names change between versions (`Model-Input`, `Body_create_item_items_post`), it covers only FastAPI, and it would be a second schema builder beside the SDK finder's. Rejected for one builder over the types FastAPI resolved.
- **The scanner in the `koopla` Python package.** On a first run the SDK isn't installed yet, and until BORG-419 it can't be. Rejected; it ships with the CLI.
- **Installing the SDK before the scan.** That writes before the questions, which ADR-0014 §7 rules out. Rejected.
- **`uv run` or `poetry run` to find the interpreter.** They may install packages. Rejected for the environment's own Python.
- **Storing the target in `pyproject.toml`'s `[tool.koopla]`.** A third file init would write. Rejected; discovery plus `--target` covers it, and a later issue can add it if people need it.
- **Keeping the root of every action's input inline,** so the Python invoicer's `koopla.json` matched the Express one byte for byte. A rule only for roots, to match another language's output, and the outputs would still differ. Rejected; a named type is an entry in both languages.

**Packaging**

- **Poetry or PDM for the repo.** uv is the fastest, installs Python itself, and has workspaces and one lockfile. Rejected.
- **The `uv_build` backend.** hatchling's `force-include` was checked against this layout. Rejected for now.
- **Black, isort and flake8.** Ruff does all three. Rejected.

## Consequences

- **Python apps join a hub as JavaScript apps do,** with the artboard's sample unchanged, FastAPI or Flask mounted in one line, sync and async alike, and `http` or `websocket` from `koopla.json`.
- **`spec/` has three checkers.** A contract change now keeps Go, TypeScript and Python in step, and `spec/AGENTS.md` says "every checker". The shared testdata and the fixtures keep them from drifting.
- **The repo gains a third toolchain:** uv and Python next to Go and Node. `make` still needs nothing installed by hand beyond uv, which installs Python.
- **Python developers need Node 24 for the CLI,** which is an npm package (ADR-0029). The docs say so. A standalone CLI binary would remove that, and is its own issue.
- **`koopla init` runs the app's import** for Python projects. An app whose import needs environment variables or services fails with `E-PYTHON-APP` and the exception's message, as `fastapi dev` would.
- **`koopla test`'s drift check skips Python projects** as `no_project` until a later issue runs the scanner there.
- **The SDK depends on Pydantic 2,** httpx, websockets and `koopla-spec`, which brings jsonschema and cryptography.
- **The SDK runs a daemon thread** once used. Async handlers of a WebSocket app run on the loop that called `connect()`.
- **BORG-473 gains the PyPI names** `koopla` and `koopla-spec` and a trusted publisher, and BORG-419's pipeline drops `Private :: Do Not Upload` and publishes the wheels.
- **CI runs longer:** Python's tests, a 3.11 entry and a Python end-to-end run.
- **Spec 0.1 doesn't change.** No document, fixture or hub code changes.
- **ADR-0001's layout** gains `sdk-py/` and the Python workspace files in this commit. ADR-0003 §4, ADR-0004 §4 and §5, ADR-0011 §1 and ADR-0014 §1 point here.
