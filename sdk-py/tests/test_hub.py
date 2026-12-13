"""The hub's API, and its problems as typed errors (ADR-0011 §7, ADR-0033 §9, §14)."""

from __future__ import annotations

import dataclasses
import re
import socket
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import httpx
import koopla._hub
import pytest
from koopla import (
    EventReceipt,
    ForbiddenError,
    HubError,
    HubUnreachableError,
    ManifestInvalidError,
    PayloadInvalidError,
    UnauthenticatedError,
    VersionConflictError,
)
from koopla._hub import HubClient
from koopla_spec import load
from koopla_spec.validate import Code, Problem, check_hub_api
from support.hub import HANG, Reply

if TYPE_CHECKING:
    from support.hub import FakeHub

pytestmark = pytest.mark.anyio

PROBLEMS = [{"code": "schema", "at": "/payload/total", "message": "must be > 0"}]


def client(hub: FakeHub, *, default: bool = False) -> HubClient:
    return HubClient(hub.url, "kpl_test", hub_from_default=default)


def problem(code: str, status: int, **extra: object) -> Reply:
    return Reply(
        status,
        {
            "type": "about:blank",
            "title": code,
            "status": status,
            "detail": f"{code}!",
            "code": code,
            **extra,
        },
    )


@pytest.mark.parametrize(
    ("reply", "error", "fields"),
    [
        (problem("unauthenticated", 401), UnauthenticatedError, {}),
        (
            problem("forbidden", 403, scope="events:publish"),
            ForbiddenError,
            {"scope": "events:publish"},
        ),
        (
            problem("version_conflict", 409, app="shop", version="2.4.1"),
            VersionConflictError,
            {"app": "shop", "version": "2.4.1"},
        ),
        (
            problem("manifest_invalid", 422, problems=PROBLEMS),
            ManifestInvalidError,
            {"problems": (Problem(Code.SCHEMA, "/payload/total", "must be > 0"),)},
        ),
        (problem("app_not_found", 404), HubError, {"status": 404}),
        (problem("a_code_from_the_future", 400), HubError, {"status": 400}),
    ],
)
async def test_each_problem_code(
    hub: FakeHub, reply: Reply, error: type[Exception], fields: dict[str, Any]
) -> None:
    hub.answers["manifests"] = reply
    hub_client = client(hub)
    try:
        with pytest.raises(error) as caught:
            await hub_client.publish_manifest({})
    finally:
        await hub_client.aclose()
    for name, value in fields.items():
        assert getattr(caught.value, name) == value


async def test_event_invalid_carries_the_event_id(hub: FakeHub) -> None:
    event_id = "evt_01M95W1M3YKGZ538QGFD6HHSN1"
    hub.answers["events"] = problem("event_invalid", 422, problems=PROBLEMS, id=event_id)
    hub_client = client(hub)
    try:
        with pytest.raises(PayloadInvalidError) as caught:
            await hub_client.publish_event("shop", "order.paid", {})
    finally:
        await hub_client.aclose()
    assert (caught.value.event, caught.value.id) == ("order.paid", event_id)
    assert caught.value.problems == (Problem(Code.SCHEMA, "/payload/total", "must be > 0"),)


async def test_a_timeout(hub: FakeHub, monkeypatch: pytest.MonkeyPatch) -> None:

    monkeypatch.setattr(koopla._hub, "REQUEST_TIMEOUT_S", 0.2)
    hub.answers["call-keys"] = HANG
    hub_client = client(hub)
    try:
        with pytest.raises(
            HubUnreachableError, match=r"didn't answer within 0\.2 seconds"
        ) as caught:
            await hub_client.call_keys()
    finally:
        await hub_client.aclose()
    assert caught.value.status is None
    assert caught.value.__cause__ is not None


async def test_a_refused_connection_names_koopla_hub_for_the_default() -> None:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    hub_client = HubClient(f"http://127.0.0.1:{port}", "t", hub_from_default=True)
    try:
        with pytest.raises(HubUnreachableError, match="Set KOOPLA_HUB") as caught:
            await hub_client.heartbeat("shop")
    finally:
        await hub_client.aclose()
    assert caught.value.hub == f"http://127.0.0.1:{port}"


async def test_a_502_with_html(hub: FakeHub) -> None:
    hub.answers["heartbeat"] = Reply(502, raw="<html>Bad gateway</html>", content_type="text/html")
    hub_client = client(hub)
    try:
        with pytest.raises(HubUnreachableError) as caught:
            await hub_client.heartbeat("shop")
    finally:
        await hub_client.aclose()
    assert caught.value.status == 502


async def test_a_4xx_without_a_problem(hub: FakeHub) -> None:
    hub.answers["heartbeat"] = Reply(404, raw="Not Found", content_type="text/plain")
    hub_client = client(hub)
    try:
        with pytest.raises(HubUnreachableError):
            await hub_client.heartbeat("shop")
    finally:
        await hub_client.aclose()


async def test_requests(hub: FakeHub) -> None:
    hub_client = client(hub)
    try:
        await hub_client.publish_manifest({"app": "shop"})
        assert await hub_client.call_keys() == [hub.keys.public_key]
        await hub_client.heartbeat("my shop")
        receipt = await hub_client.publish_event("shop", "order.paid", {"total": 1})
    finally:
        await hub_client.aclose()
    assert receipt == EventReceipt("evt_" + "0" * 26, datetime(2026, 12, 12, 10, tzinfo=UTC))
    assert [(r.method, r.path, r.authorization, r.body) for r in hub.received] == [
        ("POST", "/api/v1/manifests", "Bearer kpl_test", {"app": "shop"}),
        ("GET", "/api/v1/call-keys", "Bearer kpl_test", None),
        ("POST", "/api/v1/apps/my%20shop/heartbeat", "Bearer kpl_test", {}),
        (
            "POST",
            "/api/v1/apps/shop/events",
            "Bearer kpl_test",
            {"event": "order.paid", "payload": {"total": 1}},
        ),
    ]


def test_socket_url() -> None:
    assert (
        HubClient("http://hub:7400", "t", hub_from_default=False).socket_url("desk")
        == "ws://hub:7400/api/v1/apps/desk/socket"
    )
    assert HubClient("https://hub.example/base", "t", hub_from_default=False).socket_url("a b") == (
        "wss://hub.example/base/api/v1/apps/a%20b/socket"
    )


def _snake(name: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def test_event_receipt_matches_hub_api() -> None:
    """EventReceipt's fields are the hub-api definition's, field by field (ADR-0033 §9)."""
    definition = load("hub-api.schema.json")["$defs"]["EventReceipt"]  # type: ignore[index]
    assert [f.name for f in dataclasses.fields(EventReceipt)] == [
        _snake(p) for p in definition["properties"]
    ]
    assert (
        check_hub_api(
            "EventReceipt", {"id": "evt_" + "0" * 26, "receivedAt": "2026-12-12T10:00:00.000Z"}
        )
        == []
    )


def test_the_fake_hubs_bodies_match_hub_api(hub: FakeHub) -> None:

    keys = httpx.get(hub.url + "/api/v1/call-keys").json()
    assert check_hub_api("CallKeyList", keys) == []
    receipt = httpx.post(hub.url + "/api/v1/apps/shop/events", json={}).json()
    assert check_hub_api("EventReceipt", receipt) == []
