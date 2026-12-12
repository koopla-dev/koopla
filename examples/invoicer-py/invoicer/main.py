"""The invoicer's HTTP server: the hub's calls on POST /koopla, and the invoices it created on GET /invoices.

Run it with uvicorn invoicer.main:api, which listens on port 8000.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

from fastapi import FastAPI
from koopla.fastapi import router
from pydantic import BaseModel

from .actions import app
from .invoices import Invoice, invoices

if TYPE_CHECKING:
    from collections.abc import AsyncIterator


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # Publishes koopla.json, so the dashboard shows the invoicer online. It
    # returns at once; when the hub can't be reached yet, the first call
    # from the hub connects it.
    app.connect()  # uses KOOPLA_TOKEN
    yield
    app.close()


api = FastAPI(title="invoicer", lifespan=lifespan)
api.include_router(router(app))  # POST /koopla


class InvoiceList(BaseModel):
    """Every invoice, newest first."""

    invoices: list[Invoice]


@api.get("/invoices")
def list_invoices() -> InvoiceList:
    """The invoices this invoicer created, newest first."""
    return InvoiceList(invoices=invoices.list())
