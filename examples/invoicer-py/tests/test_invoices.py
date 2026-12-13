"""The invoices, and the app as the hub and the end-to-end test see it (ADR-0033 §13)."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from invoicer.actions import app, create_invoice
from invoicer.invoices import CreateInvoiceInput, Invoices
from invoicer.main import api
from koopla import Call
from koopla_spec.validate import check_manifest

ADA = CreateInvoiceInput(bill_to="ada@example.com", amount=42.5, currency="EUR")


def test_a_retried_call_returns_the_first_invoice() -> None:
    invoices = Invoices()
    first = invoices.create(ADA, "call_1")
    again = invoices.create(ADA.model_copy(update={"amount": 1}), "call_1")
    assert again is first
    assert invoices.list() == [first]


def test_newest_first() -> None:
    invoices = Invoices()
    first = invoices.create(ADA, "call_1")
    second = invoices.create(ADA, "call_2")
    assert (first.id, second.id) == ("inv_0001", "inv_0002")
    assert invoices.list() == [second, first]


def test_the_action_is_idempotent_by_call_id() -> None:
    call = Call("call_x", 1, "invoice-on-order", None)
    assert create_invoice(ADA, call) is create_invoice(ADA, Call("call_x", 2, None, None))


def test_koopla_json_is_the_contract_the_code_declares() -> None:
    doc = json.loads((Path(__file__).parent.parent / "koopla.json").read_text())
    check_manifest(doc)
    assert doc["app"] == app.name
    assert set(doc["actions"]) == set(app.actions)
    assert set(doc["events"]) == set(app.events)


@pytest.mark.anyio
async def test_get_invoices_by_alias() -> None:
    invoice = create_invoice(ADA, Call("call_get", 1, None, None))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=api), base_url="http://invoicer"
    ) as client:
        response = await client.get("/invoices")
    assert response.status_code == 200
    assert response.json()["invoices"][0] == {
        "id": invoice.id,
        "status": "open",
        "billTo": "ada@example.com",
        "amount": 42.5,
        "currency": "EUR",
    }


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"
