"""The billing API: POST /invoices, GET /invoices/{id}, GET /invoices, and FastAPI's own /openapi.json.

It has no Koopla code. Run it with uvicorn billing_api.main:api, which listens on port 8000.
With BILLING_API_KEY set, every route but /openapi.json wants it in the X-Api-Key header.
"""

from __future__ import annotations

import os
import threading
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.security import APIKeyHeader
from pydantic import BaseModel, Field

from .invoices import Invoice, InvoiceCreate, Invoices

invoices = Invoices()
_key = APIKeyHeader(name="X-Api-Key", auto_error=False)


def require_key(given: Annotated[str | None, Depends(_key)]) -> None:
    """Refuses a request without the key, when the API has one."""
    expected = os.environ.get("BILLING_API_KEY")
    if expected and given != expected:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "missing or wrong X-Api-Key")


class Received(BaseModel):
    """One request the API took: enough for a test to see what was sent."""

    method: str
    path: str
    api_key: str | None = Field(serialization_alias="apiKey")
    body: object | None


_received: list[Received] = []
_received_lock = threading.Lock()

api = FastAPI(title="Billing API", version="1.0.0", dependencies=[Depends(require_key)])


def record(request: Request, body: object | None = None) -> None:
    """Remembers a request to /invoices, for GET /received."""
    with _received_lock:
        _received.append(
            Received(
                method=request.method,
                path=request.url.path,
                api_key=request.headers.get("x-api-key"),
                body=body,
            )
        )


@api.post("/invoices", status_code=status.HTTP_201_CREATED, summary="Create an invoice")
def create_invoice(new: InvoiceCreate, request: Request) -> Invoice:
    """Bills a customer. It is not idempotent: the same request twice makes two invoices."""
    record(request, new.model_dump(mode="json", by_alias=True))
    return invoices.create(new)


@api.get("/invoices/{invoice_id}", summary="Get an invoice")
def get_invoice(invoice_id: str, request: Request) -> Invoice:
    """One invoice, by its id."""
    record(request)
    found = invoices.get(invoice_id)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such invoice")
    return found


class InvoiceList(BaseModel):
    """Every invoice, newest first."""

    invoices: list[Invoice]


@api.get("/invoices", summary="List invoices")
def list_invoices(request: Request) -> InvoiceList:
    """The invoices, newest first."""
    record(request)
    return InvoiceList(invoices=invoices.list())


@api.get("/received", include_in_schema=False)
def received() -> list[Received]:
    """What the API took on /invoices, oldest first: a test reads it."""
    with _received_lock:
        return list(_received)
