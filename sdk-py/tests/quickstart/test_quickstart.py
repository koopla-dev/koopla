"""The Docs quickstart's Python sample works as it is, against the fake hub (ADR-0033 §14)."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from conftest import body_of, rpc, wait_for

if TYPE_CHECKING:
    from collections.abc import Iterator
    from types import ModuleType

    from support.hub import FakeHub

SHOP = Path(__file__).parent / "shop"


@pytest.fixture
def shop(hub: FakeHub, monkeypatch: pytest.MonkeyPatch) -> Iterator[ModuleType]:
    monkeypatch.setenv("KOOPLA_TOKEN", "kpl_live_shop")
    monkeypatch.setenv("KOOPLA_HUB", hub.url)
    monkeypatch.setenv("KOOPLA_APP_URL", "")
    monkeypatch.chdir(SHOP)
    # Each test imports the shop afresh, as a new process would.
    for name in [n for n in sys.modules if n.startswith("quickstart.shop")]:
        monkeypatch.delitem(sys.modules, name)
    module = importlib.import_module("quickstart.shop.app")
    wait_for(lambda: module.app.connection == "online")
    yield module
    module.app.close()


def test_publishes_koopla_json_when_it_connects(hub: FakeHub, shop: ModuleType) -> None:
    assert shop.app.connection == "online"
    [published] = hub.requests("manifests")
    assert published.authorization == "Bearer kpl_live_shop"
    assert published.body == json.loads((SHOP / "koopla.json").read_text())


def test_answers_the_hubs_signed_refund_order_call(hub: FakeHub, shop: ModuleType) -> None:
    refunds = importlib.import_module("quickstart.shop.refunds").refunds
    refund_input = importlib.import_module("quickstart.shop.schemas").RefundInput

    body = rpc(
        "refund_order",
        {"orderId": "ord_1", "reason": "damaged"},
        rule="refund-on-return",
        event="evt_01M95W1M3YKGZ538QGFD6HHSN1",
    )
    answer = shop.app.serve(body, hub.signed("shop", body))
    assert answer.status == 200
    assert body_of(answer) == {"jsonrpc": "2.0", "id": "call_8f2k1", "result": {"refundId": "rf_1"}}
    assert refunds.created == [refund_input(order_id="ord_1", reason="damaged")]


def test_publishes_order_paid(hub: FakeHub, shop: ModuleType) -> None:
    payload = {
        "order": {"id": "ord_1"},
        "customer": {"email": "ana@example.com"},
        "total": 129.9,
        "currency": "EUR",
    }
    receipt = shop.app.publish("order.paid", payload)
    assert receipt.id.startswith("evt_")
    [sent] = hub.requests("events")
    assert (sent.path, sent.body) == (
        "/api/v1/apps/shop/events",
        {"event": "order.paid", "payload": payload},
    )
