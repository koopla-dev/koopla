"""Koopla for an http app: connecting, its state, the heartbeat and publishing (ADR-0033 §4, §8)."""

from __future__ import annotations

import concurrent.futures
import logging
import time
from typing import TYPE_CHECKING, Any, cast

import pytest
from conftest import koopla_records, manifest, wait_for
from koopla import (
    ConfigError,
    DeclarationError,
    EventReceipt,
    HubUnreachableError,
    Koopla,
    KooplaError,
    ManifestMismatchError,
    PayloadInvalidError,
    UnauthenticatedError,
)
from koopla._runtime import RUNTIME
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from support.hub import HANG, Reply

if TYPE_CHECKING:
    from collections.abc import Callable

    from support.hub import FakeHub


class OrderPaid(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    order_id: str
    total: float = Field(gt=0)


SHOP = manifest(
    "shop",
    actions={},
    events={
        "order.paid": {
            "payload": {
                "type": "object",
                "required": ["orderId", "total"],
                "properties": {
                    "orderId": {"type": "string", "minLength": 3},
                    "total": {"type": "number"},
                },
            }
        }
    },
)


def problem(code: str, status: int) -> Reply:
    return Reply(
        status,
        {"type": "about:blank", "title": code, "status": status, "detail": code, "code": code},
    )


def state_of(app: Koopla) -> str:
    """The app's state, read anew: mypy would narrow app.connection across calls."""
    return app.connection


def states(app: Koopla) -> list[tuple[str, KooplaError | None]]:
    seen: list[tuple[str, KooplaError | None]] = []
    app.on_connection(lambda state, error: seen.append((state, error)))
    return seen


def shop(make_app: Callable[..., Koopla], **options: Any) -> Koopla:
    app = make_app(SHOP, **options)
    app.event("order.paid", OrderPaid)
    return app


class TestConnect:
    def test_returns_at_once_and_goes_online(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        hub.answers["manifests"] = HANG
        app = shop(make_app)
        seen = states(app)
        started = time.monotonic()
        app.connect()
        assert time.monotonic() - started < 0.1
        wait_for(lambda: seen == [("connecting", None)])
        hub.answers.clear()

    def test_publishes_fetches_keys_and_beats(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        app = shop(make_app, url="https://tunnel.example/koopla")
        seen = states(app)
        app.connect()
        wait_for(lambda: app.connection == "online")
        wait_for(lambda: len(hub.requests("heartbeat")) >= 2)
        assert hub.sequence()[:3] == ["manifests", "call-keys", "heartbeat"]
        published = cast("dict[str, Any]", hub.requests("manifests")[0].body)
        assert published["transport"]["url"] == "https://tunnel.example/koopla"
        assert hub.requests("heartbeat")[0].path == "/api/v1/apps/shop/heartbeat"
        assert seen == [("connecting", None), ("online", None)]

    def test_never_raises_for_the_configuration(
        self, hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        app = make_app(SHOP, token=None)
        seen = states(app)
        app.connect()
        wait_for(lambda: bool(seen) and seen[-1][0] == "closed")
        assert isinstance(seen[-1][1], ConfigError)
        assert [r.levelno for r in koopla_records(logs)] == [logging.ERROR]
        assert hub.received == []

    def test_a_mismatch_is_fatal(self, make_app: Callable[..., Koopla]) -> None:
        app = make_app(SHOP)
        seen = states(app)
        app.connect()
        wait_for(lambda: bool(seen) and seen[-1][0] == "closed")
        assert isinstance(seen[-1][1], ManifestMismatchError)

    def test_an_unreachable_hub_is_offline(
        self, hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        hub.answers["manifests"] = Reply(503, raw="busy", content_type="text/plain")
        app = shop(make_app)
        seen = states(app)
        app.connect()
        wait_for(lambda: bool(seen) and seen[-1][0] == "offline")
        assert isinstance(seen[-1][1], HubUnreachableError)
        assert [r.levelno for r in koopla_records(logs)] == [logging.WARNING]

    def test_lazily_on_publish_after_offline(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        hub.answers["manifests"] = Reply(503, raw="busy", content_type="text/plain")
        app = shop(make_app)
        with pytest.raises(HubUnreachableError):
            app.publish("order.paid", OrderPaid(order_id="ord_1", total=1))
        assert state_of(app) == "offline"
        hub.answers.clear()
        receipt = app.publish("order.paid", OrderPaid(order_id="ord_1", total=1))
        assert isinstance(receipt, EventReceipt)
        assert state_of(app) == "online"

    def test_one_attempt_for_concurrent_callers(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        app = shop(make_app)
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            receipts = list(
                pool.map(
                    lambda n: app.publish("order.paid", {"orderId": f"ord_{n}", "total": 1}),
                    range(4),
                )
            )
        assert len(receipts) == 4
        assert len(hub.requests("manifests")) == 1

    def test_a_listener_that_raises_is_logged(
        self, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        app = shop(make_app)

        def broken(state: str, error: KooplaError | None) -> None:
            raise RuntimeError(state)

        remove = app.on_connection(broken)
        seen = states(app)
        app.connect()
        wait_for(lambda: [s for s, _ in seen] == ["connecting", "online"])
        assert "An on_connection listener raised" in logs.text
        remove()
        remove()

    def test_close(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = shop(make_app)
        app.connect()
        wait_for(lambda: app.connection == "online")
        app.close()
        assert state_of(app) == "closed"
        beats = len(hub.requests("heartbeat"))
        time.sleep(0.3)
        assert len(hub.requests("heartbeat")) == beats
        # An http app connects again on its next publish.
        app.publish("order.paid", {"orderId": "ord_1", "total": 1})
        assert state_of(app) == "online"
        assert len(hub.requests("manifests")) == 2

    def test_close_before_anything(self, make_app: Callable[..., Koopla]) -> None:
        app = shop(make_app)
        app.close()
        assert state_of(app) == "closed"


class TestHeartbeat:
    def test_a_revoked_token_stops_it(
        self, hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        app = shop(make_app)
        seen = states(app)
        app.connect()
        wait_for(lambda: app.connection == "online")
        hub.answers["heartbeat"] = problem("unauthenticated", 401)
        wait_for(lambda: bool(seen) and seen[-1][0] == "offline")
        assert isinstance(seen[-1][1], UnauthenticatedError)
        assert "revoked KOOPLA_TOKEN" in logs.text
        beats = len(hub.requests("heartbeat"))
        time.sleep(0.3)
        assert len(hub.requests("heartbeat")) == beats

    def test_an_unknown_app_publishes_again_on_the_next_call(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        app = shop(make_app)
        app.connect()
        wait_for(lambda: app.connection == "online")
        hub.answers["heartbeat"] = problem("app_not_found", 404)
        wait_for(lambda: app.connection == "offline")
        hub.answers.clear()
        app.publish("order.paid", {"orderId": "ord_1", "total": 1})
        assert len(hub.requests("manifests")) == 2

    def test_other_failures_are_logged(
        self, hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        app = shop(make_app)
        app.connect()
        wait_for(lambda: app.connection == "online")
        hub.answers["heartbeat"] = Reply(502, raw="<html/>", content_type="text/html")
        wait_for(lambda: "A heartbeat failed" in logs.text)
        assert state_of(app) == "online"


class TestPublish:
    def test_by_alias_with_a_receipt(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = make_app(SHOP)
        paid = app.event("order.paid", OrderPaid)
        receipt = paid.publish(OrderPaid(order_id="ord_1", total=12.5))
        assert receipt.id.startswith("evt_")
        assert hub.requests("events")[0].body == {
            "event": "order.paid",
            "payload": {"orderId": "ord_1", "total": 12.5},
        }

    def test_an_undeclared_event(self, make_app: Callable[..., Koopla]) -> None:
        with pytest.raises(DeclarationError) as caught:
            shop(make_app).publish("order.refunded", {})
        assert caught.value.declared == "order.refunded"
        assert not RUNTIME.on_loop()

    def test_the_code_type_refuses(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        with pytest.raises(PayloadInvalidError) as caught:
            shop(make_app).publish("order.paid", {"orderId": "ord_1", "total": -1})
        assert [p.at for p in caught.value.problems] == ["/total"]
        assert hub.requests("events") == []

    def test_the_contract_refuses(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        with pytest.raises(PayloadInvalidError) as caught:
            shop(make_app).publish("order.paid", {"orderId": "o", "total": 1})
        assert [(p.at, p.message) for p in caught.value.problems] == [
            ("/orderId", "must NOT have fewer than 3 characters")
        ]
        assert hub.requests("events") == []

    def test_the_hub_refuses(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        event_id = "evt_01M95W1M3YKGZ538QGFD6HHSN1"
        body = {
            "type": "about:blank",
            "title": "event_invalid",
            "status": 422,
            "detail": "no",
            "code": "event_invalid",
            "id": event_id,
            "problems": [{"code": "schema", "at": "/payload", "message": "no"}],
        }
        hub.answers["events"] = Reply(422, body)
        with pytest.raises(PayloadInvalidError) as caught:
            shop(make_app).publish("order.paid", {"orderId": "ord_1", "total": 1})
        assert caught.value.id == event_id

    @pytest.mark.anyio
    async def test_apublish(self, make_app: Callable[..., Koopla]) -> None:
        app = make_app(SHOP)
        paid = app.event("order.paid", OrderPaid)
        receipt = await paid.apublish(OrderPaid(order_id="ord_1", total=1))
        assert receipt.id.startswith("evt_")
        assert (await app.apublish("order.paid", {"orderId": "ord_2", "total": 1})).id != receipt.id


class TestDeclarations:
    def test_after_connecting_started(self, make_app: Callable[..., Koopla]) -> None:
        app = shop(make_app)
        app.connect()
        with pytest.raises(DeclarationError, match="after connecting started"):
            app.event("order.refunded", OrderPaid)
        with pytest.raises(DeclarationError):
            app.action("refund_order")

    def test_an_action_declared_twice(self, make_app: Callable[..., Koopla]) -> None:
        app = make_app()

        @app.action("create_invoice")
        def create(params: dict[str, object]) -> None: ...

        with pytest.raises(DeclarationError, match="twice"):
            app.action("create_invoice")

    def test_repr(self) -> None:
        assert repr(Koopla(name="shop")) == "Koopla(name='shop', connection='idle')"
