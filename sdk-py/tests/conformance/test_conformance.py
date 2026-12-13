"""The SDK's own code against the shared fixtures (ADR-0004 §5, ADR-0033 §14).

Every subject is the SDK's code, except responses and event messages: the SDK
writes them and never reads them, so they stay on the spec's checker. The
calls run a second time over WebSocket, sent from the fake hub's socket.
"""

from __future__ import annotations

import dataclasses
import json
import logging
from typing import TYPE_CHECKING, Any, cast

import pytest
from conftest import FAST, body_of, wait_for
from koopla import ConfigError, Koopla, ManifestInvalidError
from koopla._manifest import prepare_contract
from koopla._runtime import RUNTIME
from koopla_spec.callsig import Refused, Verified, VerifyCode
from koopla_spec.conformance import (
    ConformanceCase,
    SignedRequest,
    Subject,
    checker,
    conformance_cases,
)
from koopla_spec.validate import Code, Problem
from support.hub import FakeHub

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping, Sequence

    from koopla._app import Timers
    from koopla_spec.callsig import VerifyResult

_hub: FakeHub | None = None


@pytest.fixture(scope="module", autouse=True)
def hub() -> Iterator[FakeHub]:
    global _hub  # noqa: PLW0603 - the subjects are plain functions the runner calls
    _hub = FakeHub.start()
    yield _hub
    _hub.stop()
    _hub = None


def fake_hub() -> FakeHub:
    assert _hub is not None
    return _hub


def _names(doc: Mapping[str, Any], member: str) -> list[str]:
    value = doc.get(member)
    return list(value) if isinstance(value, dict) else []


def manifest(doc: object) -> Sequence[Problem]:
    """The check connect() runs on koopla.json."""
    names = cast("Mapping[str, Any]", doc) if isinstance(doc, dict) else {}
    try:
        prepare_contract(
            doc,
            str(names.get("app")),
            actions=_names(names, "actions"),
            events=_names(names, "events"),
        )
    except ManifestInvalidError as err:
        return err.problems
    except ConfigError:
        return []  # it passed the checker; this SDK only serves other transports
    return []


def payload(doc: object, schema: str, value: object) -> Sequence[Problem]:
    """The check serving and publishing run on each value."""
    names = cast("Mapping[str, Any]", doc)
    contract = prepare_contract(
        doc, names["app"], actions=_names(names, "actions"), events=_names(names, "events")
    )
    return contract.check(schema, value)


def _app(name: str, kind: str, timers: Timers = FAST) -> Koopla:
    transport: dict[str, str] = {"kind": kind}
    if kind == "http":
        transport["url"] = "https://app.example/koopla"
    app = Koopla(
        name=name,
        manifest={
            "koopla": "0.1",
            "app": name,
            "version": "1.0.0",
            "transport": transport,
            "actions": {"create_invoice": {"input": {"type": "object"}, "output": {}}},
        },
        hub=fake_hub().url,
        token="kpl_conformance",
        logger=logging.getLogger("koopla.conformance"),
    )
    app.action("create_invoice", dict[str, Any])(lambda _: None)
    app._wire(RUNTIME, timers)
    return app


def _invalid_request(answer: object) -> Sequence[Problem]:
    error = answer.get("error") if isinstance(answer, dict) else None
    if not isinstance(error, dict) or error.get("code") != -32600:
        return []
    return [Problem(Code(p["code"]), p["at"], p["message"]) for p in error["data"]["problems"]]


def call(doc: object) -> Sequence[Problem]:
    """A request is signed and sent through serve: the problems of a -32600, or none."""
    if not isinstance(doc, dict) or "method" not in doc:
        return checker.call(doc)  # type: ignore[misc]
    app = _app("conformance", "http")
    try:
        call_id = doc.get("id")
        body = json.dumps(doc).encode()
        headers = fake_hub().signed(
            "conformance",
            body,
            call_id=call_id if isinstance(call_id, str) and call_id else "call_conformance",
        )
        return _invalid_request(body_of(app.serve(body, headers)))
    finally:
        app.close()


def call_over_socket(doc: object) -> Sequence[Problem]:
    """A request is sent as a frame on a websocket app's connection."""
    if not isinstance(doc, dict) or "method" not in doc:
        return checker.call(doc)  # type: ignore[misc]
    app = _app("conformance", "websocket")
    try:
        app.connect()
        socket = fake_hub().next_socket()
        wait_for(lambda: app.connection == "online")
        return _invalid_request(socket.send(json.dumps(doc)))
    finally:
        app.close()


def verify(request: SignedRequest) -> VerifyResult:
    """The case's request through serve, with the case's keys on the hub and its clock."""
    hub = fake_hub()
    hub.public_keys = list(request.public_keys)
    app = _app(request.endpoint, "http", dataclasses.replace(FAST, wall=lambda: float(request.now)))
    try:
        answer = app.serve(request.body.encode(), request.headers)
    finally:
        app.close()
        hub.public_keys = [hub.keys.public_key]
    if answer.status != 401:
        return Verified()
    problem = body_of(answer)
    return Refused(VerifyCode(problem["reason"]), problem["detail"])


SDK = Subject(manifest=manifest, call=call, payload=payload, verify=verify, event=checker.event)


@pytest.mark.parametrize("case", conformance_cases(SDK), ids=lambda c: c.name)
def test_the_sdk(case: ConformanceCase) -> None:
    case.check()


@pytest.mark.parametrize(
    "case",
    [
        c
        for c in conformance_cases(dataclasses.replace(SDK, call=call_over_socket))
        if c.name.startswith("calls/")
    ],
    ids=lambda c: c.name,
)
def test_the_sdk_over_websocket(case: ConformanceCase) -> None:
    case.check()
