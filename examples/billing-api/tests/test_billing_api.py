"""The billing API as an outside app sees it: its routes, and the OpenAPI document the adapter reads."""

from __future__ import annotations

import httpx
import pytest
from billing_api.main import api, invoices

ADA = {"billTo": "ada@example.com", "amount": 42.5, "currency": "EUR"}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def client() -> httpx.AsyncClient:
    invoices._all.clear()
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://billing")


@pytest.mark.anyio
async def test_posting_an_invoice_creates_it(client: httpx.AsyncClient) -> None:
    response = await client.post("/invoices", json=ADA)
    assert response.status_code == 201
    assert response.json() == {
        "id": "inv_0001",
        "status": "open",
        "billTo": "ada@example.com",
        "amount": 42.5,
        "currency": "EUR",
    }
    assert (await client.get("/invoices/inv_0001")).json() == response.json()


@pytest.mark.anyio
async def test_posting_the_same_thing_twice_creates_two(client: httpx.AsyncClient) -> None:
    await client.post("/invoices", json=ADA)
    await client.post("/invoices", json=ADA)
    listed = (await client.get("/invoices")).json()["invoices"]
    assert [i["id"] for i in listed] == ["inv_0002", "inv_0001"]


@pytest.mark.anyio
async def test_an_unknown_invoice_is_404(client: httpx.AsyncClient) -> None:
    assert (await client.get("/invoices/inv_9999")).status_code == 404


@pytest.mark.anyio
@pytest.mark.parametrize(
    "bad",
    [{**ADA, "amount": 0}, {**ADA, "currency": "eur"}, {**ADA, "billTo": "nobody"}, {"amount": 1}],
)
async def test_a_bad_invoice_is_422(client: httpx.AsyncClient, bad: dict[str, object]) -> None:
    assert (await client.post("/invoices", json=bad)).status_code == 422


@pytest.mark.anyio
async def test_with_a_key_set_a_request_needs_it(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("BILLING_API_KEY", "secret")
    assert (await client.get("/invoices")).status_code == 401
    assert (await client.get("/invoices", headers={"X-Api-Key": "wrong"})).status_code == 401
    assert (await client.get("/invoices", headers={"X-Api-Key": "secret"})).status_code == 200


@pytest.mark.anyio
async def test_it_records_what_it_took(client: httpx.AsyncClient) -> None:
    before = len((await client.get("/received")).json())
    await client.post("/invoices", json=ADA, headers={"X-Api-Key": "k"})
    received = (await client.get("/received")).json()
    assert received[before:] == [
        {"method": "POST", "path": "/invoices", "apiKey": "k", "body": ADA},
    ]


@pytest.mark.anyio
async def test_it_publishes_an_openapi_document(client: httpx.AsyncClient) -> None:
    document = (await client.get("/openapi.json")).json()
    assert document["openapi"].startswith("3.1")
    assert set(document["paths"]) == {"/invoices", "/invoices/{invoice_id}"}
    assert "/received" not in document["paths"]
