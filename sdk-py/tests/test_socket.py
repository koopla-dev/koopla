"""A websocket app: the session, its pings and close codes, and the reconnecting loop (ADR-0033 §7, §14)."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import threading
import time
from typing import TYPE_CHECKING, Any

import pytest
from conftest import FAST, koopla_records, manifest, rpc, wait_for
from koopla import (
    Call,
    ForbiddenError,
    HubUnreachableError,
    Koopla,
    KooplaError,
    UnauthenticatedError,
)
from koopla._app import Timers
from support.hub import Reply

if TYPE_CHECKING:
    from collections.abc import Callable

    from support.hub import FakeHub, FakeSocket

DESK = manifest("desk", kind="websocket")


def frame(**options: Any) -> str:
    return rpc(**options).decode()


def desk(
    make_app: Callable[..., Koopla], handler: Callable[..., object] | None = None, **options: Any
) -> Koopla:
    app = make_app(DESK, **options)

    def echo(params: dict[str, Any]) -> dict[str, Any]:
        return params

    app.action("create_invoice")(handler or echo)
    return app


def states(app: Koopla) -> list[tuple[str, KooplaError | None]]:
    seen: list[tuple[str, KooplaError | None]] = []
    app.on_connection(lambda state, error: seen.append((state, error)))
    return seen


def online(hub: FakeHub, app: Koopla) -> FakeSocket:
    app.connect()
    socket = hub.next_socket()
    wait_for(lambda: app.connection == "online")
    return socket


def test_the_handshake(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    app = desk(make_app)
    seen = states(app)
    started = time.monotonic()
    app.connect()
    assert time.monotonic() - started < 0.1
    hub.next_socket()
    wait_for(lambda: [s for s, _ in seen] == ["connecting", "online"])
    assert hub.upgrades[0].path == "/api/v1/apps/desk/socket"
    assert hub.upgrades[0].authorization == "Bearer kpl_test_4f9a"
    assert hub.upgrades[0].protocols == ("koopla.v1",)
    assert hub.sequence() == ["manifests"]


def test_calls_on_their_session(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    socket = online(hub, desk(make_app))
    assert socket.send(frame(params={"a": 1})) == {
        "jsonrpc": "2.0",
        "id": "call_8f2k1",
        "result": {"a": 1},
    }
    assert socket.send(frame(method="nope", call_id="call_2"))["error"]["code"] == -32601  # type: ignore[index]
    assert socket.send("{not json")["error"]["code"] == -32700  # type: ignore[index]


def test_several_calls_in_flight(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    release = threading.Event()

    def slow(params: dict[str, Any], call: Call) -> str:
        if call.id == "call_slow":
            release.wait(5)
        return call.id

    socket = online(hub, desk(make_app, slow))
    socket.send_only(frame(call_id="call_slow"))
    assert socket.send(frame(call_id="call_fast"))["result"] == "call_fast"  # type: ignore[index]
    release.set()
    assert socket.next_answer()["result"] == "call_slow"  # type: ignore[index]


def test_a_replay_is_dropped(
    hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
) -> None:
    socket = online(hub, desk(make_app))
    socket.send(frame())
    socket.send_only(frame())
    wait_for(lambda: "has already run, so it was dropped" in logs.text)
    assert socket.send(frame(call_id="call_2"))["id"] == "call_2"  # type: ignore[index]
    assert len(socket.answers()) == 2


def test_a_binary_frame_is_dropped(
    hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
) -> None:
    socket = online(hub, desk(make_app))
    socket.send_only(b"\x00")
    socket.send_only(json.dumps({"jsonrpc": "2.0", "id": "ping_99", "result": {}}))
    wait_for(lambda: "binary frame" in logs.text and "no ping in flight" in logs.text)
    assert app_alive(socket)


def app_alive(socket: FakeSocket) -> bool:
    return bool(socket.send(frame(call_id="call_alive"))["id"] == "call_alive")  # type: ignore[index]


def test_pings_and_no_heartbeat(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    socket = online(hub, desk(make_app))
    wait_for(lambda: len(socket.pings()) >= 2)
    assert socket.pings()[0] == {"jsonrpc": "2.0", "id": "ping_1", "method": "ping"}
    assert hub.requests("heartbeat") == []
    assert hub.requests("call-keys") == []


def test_an_unanswered_ping_reconnects(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    hub.answer_pings = False
    app = desk(make_app)
    seen = states(app)
    first = online(hub, app)
    assert first.closed().code == 1000
    wait_for(lambda: any(s == "offline" for s, _ in seen))
    offline = next(e for s, e in seen if s == "offline")
    assert isinstance(offline, HubUnreachableError)
    assert "didn't answer a ping within 0.2 seconds" in str(offline)
    hub.answer_pings = True
    hub.next_socket()
    wait_for(lambda: app.connection == "online")


@pytest.mark.parametrize(
    ("code", "error", "state"),
    [
        (4001, UnauthenticatedError, "closed"),
        (4003, ForbiddenError, "closed"),
        (1002, HubUnreachableError, "offline"),
        (1003, HubUnreachableError, "offline"),
        (1009, HubUnreachableError, "offline"),
        (1001, HubUnreachableError, "offline"),
        (1011, HubUnreachableError, "offline"),
    ],
)
def test_each_close_code(  # noqa: PLR0913, PLR0917 - fixtures and parameters
    hub: FakeHub,
    make_app: Callable[..., Koopla],
    logs: pytest.LogCaptureFixture,
    code: int,
    error: type[KooplaError],
    state: str,
) -> None:
    app = desk(make_app, timers=dataclasses.replace(FAST, backoff_first_s=5))
    seen = states(app)
    socket = online(hub, app)
    socket.close(code, "going")
    wait_for(lambda: bool(seen) and seen[-1][0] == state)
    assert isinstance(seen[-1][1], error)
    bug = "which is a bug in the SDK or the hub" in logs.text
    assert bug == (code in {1002, 1003, 1009})
    if state == "closed":
        assert [r for r in koopla_records(logs) if r.levelno == logging.ERROR]


def test_a_lost_connection(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    app = desk(make_app)
    seen = states(app)
    socket = online(hub, app)
    socket.drop()
    wait_for(lambda: any(s == "offline" for s, _ in seen))
    assert "the connection was lost" in str(next(e for s, e in seen if s == "offline"))
    hub.next_socket()
    wait_for(lambda: app.connection == "online")


def test_a_refused_401_handshake_stops(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    hub.refuse_upgrades = Reply(
        401,
        {
            "type": "about:blank",
            "title": "unauthenticated",
            "status": 401,
            "detail": "no",
            "code": "unauthenticated",
        },
    )
    app = desk(make_app)
    seen = states(app)
    app.connect()
    wait_for(lambda: bool(seen) and seen[-1][0] == "closed")
    assert isinstance(seen[-1][1], UnauthenticatedError)
    time.sleep(0.2)
    assert len(hub.upgrades) == 1


def test_a_refused_503_handshake_retries_with_backoff(
    hub: FakeHub, make_app: Callable[..., Koopla]
) -> None:
    hub.refuse_upgrades = Reply(503, {"detail": "busy"})
    app = desk(make_app)
    app.connect()
    wait_for(lambda: len(hub.upgrades) >= 3)
    assert app.connection in {"offline", "connecting"}
    hub.refuse_upgrades = None
    hub.next_socket()
    wait_for(lambda: app.connection == "online")


def test_backoff() -> None:
    timers = Timers(rand=lambda: 0.0)
    assert [timers.backoff_s(n) for n in range(8)] == [0.5, 1, 2, 4, 8, 16, 30, 30]
    assert Timers(rand=lambda: 0.999).backoff_s(0) == pytest.approx(0.9995)


def test_close(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    app = desk(make_app)
    socket = online(hub, app)
    app.close()
    assert app.connection == "closed"
    assert socket.closed().code == 1000
    time.sleep(0.2)
    assert len(hub.upgrades) == 1


def test_url_is_ignored_with_a_warning(
    hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
) -> None:
    app = desk(make_app, url="https://desk.example/koopla")
    online(hub, app)
    assert hub.requests("manifests")[0].body == DESK
    assert logs.text.count("KOOPLA_APP_URL and the url option are ignored") == 1


def test_publish_doesnt_wait_for_the_connection(
    hub: FakeHub, make_app: Callable[..., Koopla]
) -> None:
    hub.refuse_upgrades = Reply(503, {"detail": "busy"})
    doc = manifest("desk", kind="websocket", events={"note.saved": {"payload": {"type": "object"}}})
    app = make_app(doc)
    app.action("create_invoice", dict[str, Any])(lambda params: params)
    app.event("note.saved", dict)
    receipt = app.publish("note.saved", {"id": "n1"})
    assert receipt.id.startswith("evt_")
    assert hub.sequence() == ["manifests", "events"]


def test_an_async_handler_is_cancelled_when_its_session_ends(
    hub: FakeHub, make_app: Callable[..., Koopla]
) -> None:
    cancelled = threading.Event()

    async def forever(params: dict[str, Any]) -> None:
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled.set()
            raise

    app = desk(make_app, forever)
    socket = online(hub, app)
    socket.send_only(frame())
    time.sleep(0.1)
    app.close()
    assert cancelled.wait(5)


def test_a_sync_handlers_answer_is_dropped(
    hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
) -> None:
    started, release = threading.Event(), threading.Event()

    def slow(params: dict[str, Any]) -> str:
        started.set()
        release.wait(5)
        return "late"

    app = desk(make_app, slow)
    socket = online(hub, app)
    socket.send_only(frame())
    assert started.wait(5)
    app.close()
    release.set()
    wait_for(lambda: "The answer of create_invoice was dropped" in logs.text)
    assert socket.answers() == []


def test_handlers_run_where_adr_0033_says(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    threads: list[str] = []

    def sync(params: dict[str, Any]) -> None:
        threads.append(threading.current_thread().name)

    socket = online(hub, desk(make_app, sync))
    socket.send(frame())
    assert threads[0] not in {"koopla-io", threading.current_thread().name}

    loops: list[str] = []

    async def on_loop(params: dict[str, Any]) -> None:
        loops.append(threading.current_thread().name)

    socket = online(hub, _second_desk(make_app, on_loop))
    socket.send(frame())
    assert loops == ["koopla-io"]


def _second_desk(make_app: Callable[..., Koopla], handler: Callable[..., object]) -> Koopla:
    app = make_app(manifest("desk2", kind="websocket"))
    app.action("create_invoice")(handler)
    return app


@pytest.mark.anyio
async def test_an_async_handler_runs_on_the_loop_that_connected(
    hub: FakeHub, make_app: Callable[..., Koopla]
) -> None:
    loops: list[asyncio.AbstractEventLoop] = []

    async def handler(params: dict[str, Any]) -> None:
        loops.append(asyncio.get_running_loop())

    app = desk(make_app, handler)
    app.connect()
    socket = await asyncio.to_thread(hub.next_socket)
    await asyncio.to_thread(socket.send, frame())
    assert loops == [asyncio.get_running_loop()]
