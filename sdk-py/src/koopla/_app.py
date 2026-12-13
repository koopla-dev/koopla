"""Koopla: declarations, the connection to the hub and its state, and publishing (ADR-0033 §2, §4, §8).

An http app connects with one attempt at a time; a websocket app keeps its
connection open until close(), reconnecting with backoff (ADR-0031 §7).
Everything that connects runs on the koopla-io loop (ADR-0033 §5), and only
code on that loop changes the connection's state. It wires the other modules.
"""

from __future__ import annotations

import asyncio
import functools
import math
import os
import random
import time
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import TYPE_CHECKING, Any, Generic, Literal, TypeVar, cast

from koopla._call import Action, Answered, Calls, Ready, Replayed, payload_value
from koopla._config import check_app_url, check_config, read_config
from koopla._errors import (
    ConfigError,
    DeclarationError,
    ForbiddenError,
    HubError,
    KooplaError,
    ManifestInvalidError,
    ManifestMismatchError,
    UnauthenticatedError,
    VersionConflictError,
)
from koopla._hub import HubClient
from koopla._manifest import prepare_contract, published_document, read_manifest_file
from koopla._replay import ReplayCache
from koopla._runtime import RUNTIME, Runtime, reset_after_fork
from koopla._serve import Server
from koopla._socket import Session, SessionEnd, SessionOptions, Timing
from koopla._types import CodeType, code_type, handler_signature

if TYPE_CHECKING:
    import concurrent.futures
    import logging
    from collections.abc import Callable, Coroutine, Mapping, Sequence

    from koopla._hub import EventReceipt
    from koopla._manifest import Contract
    from koopla._serve import Answer

T = TypeVar("T")
F = TypeVar("F", bound="Callable[..., object]")

ConnectionState = Literal["idle", "connecting", "online", "offline", "closed"]
"""Where the app's connection to its hub stands (ADR-0031 §7).

- idle: nothing has connected yet
- connecting: an attempt is running
- online: the last attempt succeeded; for a websocket app, its connection is open
- offline: the last attempt failed, or a websocket app's connection closed. An
  http app tries again on its next call or publish, and a websocket app after
  its backoff
- closed: close() ran, or the app met an error that retrying can't fix
"""

_FATAL = (
    ConfigError,
    ManifestInvalidError,
    ManifestMismatchError,
    VersionConflictError,
    UnauthenticatedError,
    ForbiddenError,
)
"""The errors retrying can't fix."""


@dataclass(frozen=True)
class Timers(Timing):
    """Every timer the SDK keeps, and its random source. Tests shorten them."""

    heartbeat_s: float = 30.0
    """How often a connected http app tells the hub it is there (ADR-0005 §7)."""
    key_refresh_s: float = 60.0
    """The keys are fetched again at most this often when none verifies (spec §7)."""
    backoff_first_s: float = 1.0
    backoff_max_s: float = 60.0
    rand: Callable[[], float] = field(default=random.random)
    """Uniform in [0, 1), for the backoff's jitter."""
    clock: Callable[[], float] = field(default=time.monotonic)
    """For intervals."""
    wall: Callable[[], float] = field(default=time.time)
    """Seconds since the epoch, which signatures are checked against."""

    def backoff_s(self, failures: int) -> float:
        """How long a websocket app waits after failures attempts in a row: 1 s doubling to 60 s, times 0.5 to 1."""
        return min(self.backoff_first_s * 2.0**failures, self.backoff_max_s) * (
            0.5 + self.rand() / 2
        )


class Event(Generic[T]):
    """A declared event, which publishes a typed payload."""

    def __init__(self, app: Koopla, name: str, payload: type[T]) -> None:
        self._app = app
        self.name: str = name
        self.payload: type[T] = payload

    def publish(self, payload: T) -> EventReceipt:
        """Publishes the event from sync code. See Koopla.publish."""
        return self._app.publish(self.name, payload)

    async def apublish(self, payload: T) -> EventReceipt:
        """Publishes the event from async code. See Koopla.apublish."""
        return await self._app.apublish(self.name, payload)

    def __repr__(self) -> str:
        return f"Event({self.name!r})"


@dataclass(frozen=True)
class _Prepared:
    """What connecting's local steps produce, kept once they pass."""

    hub: HubClient
    contract: Contract
    document: Mapping[str, object]


@dataclass(frozen=True)
class _Connected:
    """An http app's connection: what serving uses."""

    contract: Contract
    keys: _HubKeys


class Koopla:
    """An app that joins a hub.

    Making one reads KOOPLA_HUB, KOOPLA_TOKEN and KOOPLA_APP_URL, and checks
    them on connect(), so it never raises for a missing variable and never
    touches the network.
    """

    def __init__(  # noqa: PLR0913 - the options of ADR-0033 §2, keyword-only
        self,
        *,
        name: str,
        manifest: Mapping[str, object] | None = None,
        hub: str | None = None,
        token: str | None = None,
        url: str | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        """Makes the app. name is its id: koopla.json's "app"."""
        self._config = read_config(
            name=name,
            manifest=manifest,
            hub=hub,
            token=token,
            url=url,
            logger=logger,
            env=os.environ,
        )
        self._logger = self._config.logger
        self._actions: dict[str, Action] = {}
        self._events: dict[str, Event[Any]] = {}
        self._payload_types: dict[str, CodeType] = {}
        self._replays = ReplayCache()
        self._calls = Calls(name, self._actions, self._logger, self._replays)
        self._listeners: list[Callable[[ConnectionState, KooplaError | None], None]] = []
        self._state: ConnectionState = "idle"
        self._locked = False
        self._prepared: _Prepared | None = None
        # An http app's connection.
        self._connected: _Connected | None = None
        self._connecting: asyncio.Future[_Connected] | None = None
        self._heartbeat: asyncio.Task[None] | None = None
        # A websocket app's connection, and the loop its async handlers run on.
        self._socket: asyncio.Task[None] | None = None
        self._session: Session | None = None
        self._published = False
        self._handler_loop: asyncio.AbstractEventLoop | None = None
        # One more on each close(), so an attempt that started before it ends quietly.
        self._epoch = 0
        self._wire(RUNTIME, Timers())
        reset_after_fork(self._after_fork)

    def _wire(self, runtime: Runtime, timers: Timers) -> None:
        """Sets the thread and the timers the app uses. Tests pass their own."""
        self._runtime = runtime
        self._timers = timers
        self._server = Server(
            self._config.name,
            self._calls,
            self._http_connection,
            runtime,
            self._logger,
            timers.wall,
        )

    @property
    def name(self) -> str:
        """The app id."""
        return self._config.name

    @property
    def connection(self) -> ConnectionState:
        """Where the app's connection to its hub stands."""
        return self._state

    @property
    def actions(self) -> Mapping[str, Action]:
        """The actions the code declares, read-only."""
        return MappingProxyType(self._actions)

    @property
    def events(self) -> Mapping[str, Event[Any]]:
        """The events the code declares, read-only."""
        return MappingProxyType(self._events)

    def on_connection(
        self, listener: Callable[[ConnectionState, KooplaError | None], None]
    ) -> Callable[[], None]:
        """Calls listener on every change of connection, with the error behind offline or closed.

        Listeners run on the SDK's own thread. Returns a function that removes the listener.
        """

        def entry(state: ConnectionState, error: KooplaError | None) -> None:
            listener(state, error)

        self._listeners.append(entry)
        return lambda: self._listeners.remove(entry) if entry in self._listeners else None

    def action(self, name: str, input: type[Any] | None = None) -> Callable[[F], F]:  # noqa: A002 - ADR-0033 §2 names it input
        """Declares an action other apps can call, as a decorator that returns the handler unchanged.

        The handler takes (input) or (input, call), may be def or async def,
        and returns a value sent as JSON. Its input type is the input argument,
        or else its first parameter's annotation.

        Raises:
            DeclarationError: for a name declared twice, a declaration after
                connecting started, or input types the SDK can't read.
        """
        self._declarable("action", name, self._actions)

        def decorate(handler: F) -> F:
            self._declarable("action", name, self._actions)
            signature = handler_signature(handler, name, input)
            self._actions[name] = Action(
                name,
                signature.input.type,
                signature.output.type if signature.output is not None else None,
                handler,
                signature,
            )
            return handler

        return decorate

    def event(self, name: str, payload: type[T]) -> Event[T]:
        """Declares an event this app publishes, and returns it.

        Raises:
            DeclarationError: as action does, or for a type Pydantic can't validate.
        """
        self._declarable("event", name, self._events)
        self._payload_types[name] = code_type(payload, name, "payload")
        event = Event(self, name, payload)
        self._events[name] = event
        return event

    def publish(self, event: str, payload: object) -> EventReceipt:
        """Publishes a declared event from sync code, connecting first if the app isn't connected.

        Raises:
            DeclarationError: when the event isn't declared.
            PayloadInvalidError: when the code's type or the contract refuses the payload.
            KooplaError: for the configuration or the hub.
            RuntimeError: on the SDK's own thread, where apublish works.
        """
        self._declared(event)
        return self._runtime.run_sync(self._publish(event, payload), self._logger)

    async def apublish(self, event: str, payload: object) -> EventReceipt:
        """Publishes a declared event from async code. It raises as publish does."""
        self._declared(event)
        return await self._runtime.arun(self._publish(event, payload))

    def connect(self) -> None:
        """Starts connecting on the SDK's own thread and returns at once. It never raises.

        Where it stands is connection, and on_connection's listeners hear
        each change. An http app also connects on its first call or publish.
        A websocket app keeps its connection open until close().
        """
        self._locked = True
        try:
            self._handler_loop = asyncio.get_running_loop()
        except RuntimeError:
            self._handler_loop = None
        self._runtime.submit(self._connect()).add_done_callback(_retrieved)

    def close(self) -> None:
        """Stops the heartbeat, or a websocket app's connection, and marks the app closed.

        It doesn't wait for handlers. An http app connects again on its next call or publish.
        """
        if self._runtime.started and not self._runtime.on_loop():
            self._runtime.submit(self._aclose()).result()
        else:
            self._close_now()

    def serve(self, body: bytes, headers: Mapping[str, str]) -> Answer:
        """Serves one of the hub's calls from sync code, such as a Flask view.

        It takes the request's raw body and its headers, in any case.
        """
        self._locked = True
        return self._server.serve(body, headers)

    async def aserve(self, body: bytes, headers: Mapping[str, str]) -> Answer:
        """Serves one of the hub's calls from async code, such as a FastAPI route."""
        self._locked = True
        return await self._server.aserve(body, headers)

    def __repr__(self) -> str:
        return f"Koopla(name={self.name!r}, connection={self._state!r})"

    # Declarations.

    def _declarable(
        self, kind: Literal["action", "event"], name: str, declared: Mapping[str, object]
    ) -> None:
        if self._locked:
            msg = f"The {kind} {name} is declared after connecting started. Declare every action and event first."
            raise DeclarationError(name, msg)
        if name in declared:
            msg = f"The {kind} {name} is declared twice."
            raise DeclarationError(name, msg)

    def _declared(self, event: str) -> None:
        if event not in self._events:
            msg = f"{event} isn't declared. Declare it with app.event before publishing it."
            raise DeclarationError(event, msg)

    # On the I/O loop from here on.

    def _set_state(self, state: ConnectionState, error: KooplaError | None = None) -> None:
        if state == self._state:
            return
        self._state = state
        for listener in list(self._listeners):
            try:
                listener(state, error)
            except Exception:
                self._logger.exception("An on_connection listener raised")

    def _failed(self, error: KooplaError) -> None:
        """An attempt failed: closed when retrying can't fix it, offline when it may."""
        if isinstance(error, _FATAL):
            self._logger.error(
                "Can't connect to the hub, and retrying won't help: %s", error, exc_info=error
            )
            self._set_state("closed", error)
        else:
            self._logger.warning("Can't connect to the hub: %s", error, exc_info=error)
            self._set_state("offline", error)

    async def _connect(self) -> None:
        try:
            prepared = await self._prepare_or_fail()
            if prepared.contract.kind == "http":
                await self._http_connection()
            elif self._socket is None:
                self._socket = asyncio.ensure_future(self._run_socket(prepared))
        except KooplaError:
            return  # logged, and in connection

    async def _prepare_or_fail(self) -> _Prepared:
        if self._prepared is None:
            try:
                self._prepared = self._prepare()
            except KooplaError as err:
                self._failed(err)
                raise
        return self._prepared

    def _prepare(self) -> _Prepared:
        """Connecting's local steps: koopla.json, the settings and the names."""
        self._locked = True
        config = self._config
        doc = config.manifest if config.manifest is not None else read_manifest_file()
        settings = check_config(config)
        contract = prepare_contract(doc, self.name, actions=self._actions, events=self._events)
        url = None
        if contract.kind == "http":
            url = check_app_url(config.url)
        elif config.url is not None:
            self._logger.warning(
                "koopla.json's transport is websocket, which has no URL, so KOOPLA_APP_URL and the url option are ignored"
            )
        hub = HubClient(settings.hub, settings.token, hub_from_default=config.hub_from_default)
        return _Prepared(hub, contract, published_document(contract, url))

    async def _http_connection(self) -> _Connected:
        """An http app's connection, once connected. Otherwise one attempt, which every caller shares."""
        if self._connected is not None:
            return self._connected
        if self._connecting is None:
            attempt = asyncio.ensure_future(self._attempt(self._epoch))
            self._connecting = attempt
            attempt.add_done_callback(self._attempted)
        return await asyncio.shield(self._connecting)

    def _attempted(self, attempt: asyncio.Future[_Connected]) -> None:
        if self._connecting is attempt:
            self._connecting = None
        _retrieved(attempt)

    async def _attempt(self, epoch: int) -> _Connected:
        """One attempt, which ends quietly when close() ran since epoch."""
        prepared = await self._prepare_or_fail()
        if prepared.contract.kind != "http":
            msg = (
                f"{self.name} is a websocket app: it takes the hub's calls on its connection, "
                "which connect() opens, and never through serve."
            )
            raise ConfigError("transport", msg)
        if epoch != self._epoch:
            raise prepared.hub.unreachable(None, "the app was closed while it connected")
        hub = prepared.hub
        self._set_state("connecting")
        try:
            await hub.publish_manifest(prepared.document)
            keys = _HubKeys(hub, await hub.call_keys(), self._timers, self._logger)
        except KooplaError as err:
            if epoch == self._epoch:
                self._failed(err)
            raise
        if epoch != self._epoch:
            raise hub.unreachable(None, "the app was closed while it connected")
        connected = _Connected(prepared.contract, keys)
        self._connected = connected
        self._start_heartbeat(hub)
        self._set_state("online")
        return connected

    async def _publish(self, event: str, payload: object) -> EventReceipt:
        prepared = await self._prepare_or_fail()
        if prepared.contract.kind == "http":
            await self._http_connection()
        elif not self._published:
            # A websocket app publishes its manifest if nothing has yet, and
            # never waits for its connection, which carries only calls.
            await prepared.hub.publish_manifest(prepared.document)
            self._published = True
        sent = payload_value(event, self._payload_types[event], payload, prepared.contract)
        return await prepared.hub.publish_event(self.name, event, sent)

    async def _aclose(self) -> None:
        self._close_now()

    def _close_now(self) -> None:
        self._epoch += 1
        self._stop_heartbeat()
        self._connected = None
        # The next connection reads koopla.json again, with a new client.
        prepared, self._prepared = self._prepared, None
        if prepared is not None:
            _hold(asyncio.ensure_future(prepared.hub.aclose()))
        socket, session = self._socket, self._session
        self._socket = self._session = None
        if session is not None:
            session.close()
        if socket is not None:
            socket.cancel()
        self._set_state("closed")

    # The heartbeat of an http app.

    def _start_heartbeat(self, hub: HubClient) -> None:
        self._stop_heartbeat()
        self._heartbeat = asyncio.ensure_future(self._beat(hub))

    def _stop_heartbeat(self) -> None:
        if self._heartbeat is not None:
            self._heartbeat.cancel()
            self._heartbeat = None

    async def _beat(self, hub: HubClient) -> None:
        while True:
            await asyncio.sleep(self._timers.heartbeat_s)
            try:
                await hub.heartbeat(self.name)
            except UnauthenticatedError as err:
                revoked = (
                    "The hub revoked KOOPLA_TOKEN, so the heartbeat stopped. Run koopla pair again."
                )
                self._logger.error(revoked)  # noqa: TRY400 - a message for people; the error goes to on_connection
                self._disconnect(err)
                return
            except HubError as err:
                if err.problem.get("code") != "app_not_found":
                    self._logger.warning("A heartbeat failed. The next one tries again: %s", err)
                    continue
                self._logger.warning(
                    "The hub doesn't know this app any more. It publishes koopla.json again on the next call or publish."
                )
                self._disconnect(err)
                return
            except KooplaError as err:
                self._logger.warning("A heartbeat failed. The next one tries again: %s", err)

    def _disconnect(self, error: KooplaError) -> None:
        """Leaves an http app offline: its next call or publish connects again."""
        self._heartbeat = None
        self._connected = None
        self._set_state("offline", error)

    # The connection of a websocket app.

    async def _run_socket(self, prepared: _Prepared) -> None:
        """Publish, open, serve until the connection ends, wait, and again, until close() or a fatal error."""
        hub = prepared.hub
        failures = 0
        while True:
            self._set_state("connecting")
            try:
                await hub.publish_manifest(prepared.document)
                self._published = True
                session = await Session.open(self._session_options(hub, prepared.contract))
            except KooplaError as err:
                end = SessionEnd(err, fatal=isinstance(err, _FATAL))
            except Exception as err:  # noqa: BLE001 - a bug in the SDK must not stop reconnecting
                end = SessionEnd(hub.unreachable(None, f"the SDK failed: {err!r}"), fatal=False)
            else:
                self._session = session
                self._set_state("online")
                end = await session.ended
                self._session = None
            if end.answered_ping:
                failures = 0
            if end.fatal:
                self._socket = None
                self._logger.error(
                    "The connection to the hub stopped, and won't be opened again until the app connects anew: %s",
                    end.error,
                )
                self._set_state("closed", end.error)
                return
            wait = self._timers.backoff_s(failures)
            failures += 1
            self._logger.warning(
                "The connection to the hub is down. It tries again in %d s: %s",
                math.ceil(wait),
                end.error,
            )
            self._set_state("offline", end.error)
            await asyncio.sleep(wait)

    def _session_options(self, hub: HubClient, contract: Contract) -> SessionOptions:
        return SessionOptions(
            url=hub.socket_url(self.name),
            token=hub.token,
            logger=self._logger,
            timing=self._timers,
            unreachable=lambda why: hub.unreachable(None, why),
            refused=hub.problem_error,
            on_call=functools.partial(self._socket_call, contract),
        )

    async def _socket_call(self, contract: Contract, body: bytes) -> bytes | None:
        prepared = self._calls.prepare(body, contract)
        if isinstance(prepared, Replayed):
            self._logger.warning(
                "Attempt %d of the call %s has already run, so it was dropped",
                prepared.attempt,
                prepared.id,
                extra={"koopla": {"call": prepared.id, "attempt": prepared.attempt}},
            )
            return None
        if isinstance(prepared, Answered):
            return prepared.body
        try:
            result = await self._run_handler(prepared)
        except Exception as err:  # noqa: BLE001 - any failure is the call's -32603
            return self._calls.failed(prepared, err).body
        return self._calls.finish(prepared, result, contract).body

    async def _run_handler(self, ready: Ready) -> object:
        """Runs a socket call's handler where ADR-0033 §5 says, cancelled when its session ends."""
        handler, args = ready.action.handler, ready.args()
        if ready.is_async:
            coro = cast("Coroutine[object, object, object]", handler(*args))
            loop = self._handler_loop
            if loop is not None and loop.is_running() and not loop.is_closed():
                return await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(coro, loop))
            return await coro
        running = asyncio.get_running_loop().run_in_executor(
            None, functools.partial(handler, *args)
        )
        try:
            return await asyncio.shield(running)
        except asyncio.CancelledError:
            running.add_done_callback(functools.partial(self._dropped, ready))
            raise

    def _dropped(self, ready: Ready, running: asyncio.Future[object]) -> None:
        _retrieved(running)
        self._logger.warning(
            "The answer of %s was dropped: its connection closed first, and the hub recorded the call as interrupted",
            ready.action.name,
            extra={
                "koopla": {
                    "call": ready.call.id,
                    "action": ready.action.name,
                    "attempt": ready.call.attempt,
                }
            },
        )

    def _after_fork(self) -> None:
        """A forked child starts with no thread, no connection and an empty replay cache."""
        self._replays.after_fork()
        self._prepared = self._connected = self._connecting = None
        self._heartbeat = self._socket = self._session = None
        self._published = False
        self._handler_loop = None
        self._state = "idle"


class _HubKeys:
    """The hub's call keys, fetched again at most once a key_refresh_s."""

    def __init__(
        self, hub: HubClient, keys: Sequence[str], timers: Timers, logger: logging.Logger
    ) -> None:
        self._hub = hub
        self._keys = keys
        self._timers = timers
        self._logger = logger
        self._refreshed_at: float | None = None

    def current(self) -> Sequence[str]:
        return self._keys

    async def refresh(self) -> bool:
        now = self._timers.clock()
        if self._refreshed_at is not None and now - self._refreshed_at < self._timers.key_refresh_s:
            return False
        self._refreshed_at = now
        try:
            self._keys = await self._hub.call_keys()
        except KooplaError as err:
            self._logger.warning("Can't fetch the hub's call keys again: %s", err)
            return False
        return True


# Tasks nothing awaits, held until they end so they aren't collected.
_HELD: set[asyncio.Future[None]] = set()


def _hold(task: asyncio.Future[None]) -> None:
    _HELD.add(task)
    task.add_done_callback(_HELD.discard)


def _retrieved(future: asyncio.Future[Any] | concurrent.futures.Future[Any]) -> None:
    """Marks a future's exception as seen: whoever awaited it has it, or it was logged."""
    if not future.cancelled():
        future.exception()
