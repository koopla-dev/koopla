"""Fixtures for the SDK's tests: a fake hub, and apps on it with short timers."""

from __future__ import annotations

import json
import logging
import time
from typing import TYPE_CHECKING, Any

import pytest
from koopla import Koopla
from koopla._app import Timers
from koopla._runtime import RUNTIME
from support.hub import FakeHub

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Mapping

    from koopla import Answer

FAST = Timers(
    ping_s=0.2,
    ping_timeout_s=0.2,
    open_timeout_s=2,
    heartbeat_s=0.1,
    backoff_first_s=0.02,
    backoff_max_s=0.1,
)
"""The SDK's timers, short enough for tests."""

TOKEN = "kpl_test_4f9a"


def manifest(app: str = "invoicer", kind: str = "http", **members: object) -> dict[str, object]:
    """A koopla.json with one action, create_invoice, that takes an object."""
    transport: dict[str, object] = {"kind": kind}
    if kind == "http":
        transport["url"] = f"https://{app}.example/koopla"
    doc: dict[str, object] = {
        "koopla": "0.1",
        "app": app,
        "version": "1.0.0",
        "transport": transport,
        "actions": {"create_invoice": {"input": {"type": "object"}, "output": {}}},
    }
    doc.update(members)
    return doc


def wait_for(predicate: Callable[[], bool], timeout: float = 5) -> None:
    """Polls until predicate holds, or fails the test."""
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            pytest.fail("timed out waiting")
        time.sleep(0.005)


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def hub() -> Iterator[FakeHub]:
    fake = FakeHub.start()
    yield fake
    fake.stop()


@pytest.fixture
def make_app(hub: FakeHub) -> Iterator[Callable[..., Koopla]]:
    """Makes apps on the fake hub with FAST timers, and closes them after the test."""
    apps: list[Koopla] = []

    def make(
        doc: Mapping[str, object] | None = None, *, timers: Timers = FAST, **options: Any
    ) -> Koopla:
        document = manifest() if doc is None else doc
        options.setdefault("hub", hub.url)
        options.setdefault("token", TOKEN)
        app = Koopla(name=str(document["app"]), manifest=document, **options)
        app._wire(RUNTIME, timers)
        apps.append(app)
        return app

    yield make
    for app in apps:
        app.close()


def koopla_records(logs: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    """The SDK's own log records, without asyncio's or the fake hub's."""
    return [r for r in logs.records if r.name == "koopla" or r.name.startswith("koopla.")]


@pytest.fixture
def logs(caplog: pytest.LogCaptureFixture) -> pytest.LogCaptureFixture:
    caplog.set_level(logging.DEBUG, logger="koopla")
    return caplog


def rpc(
    method: str = "create_invoice",
    params: object = None,
    *,
    call_id: str = "call_8f2k1",
    attempt: int = 1,
    **meta: str,
) -> bytes:
    """A call's JSON-RPC request, as the hub sends it."""
    return json.dumps(
        {
            "jsonrpc": "2.0",
            "id": call_id,
            "method": method,
            "params": {} if params is None else params,
            "meta": {"attempt": attempt, **meta},
        }
    ).encode()


def body_of(answer: Answer) -> Any:
    """An answer's body, parsed."""
    return json.loads(answer.body)
