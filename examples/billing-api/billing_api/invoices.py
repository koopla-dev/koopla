"""The billing API's invoices, in memory. A real one keeps them in its database; the example forgets them when it stops."""

from __future__ import annotations

import threading
from typing import Literal

from pydantic import BaseModel, EmailStr, Field


class InvoiceCreate(BaseModel):
    """What POST /invoices takes."""

    bill_to: EmailStr = Field(alias="billTo", description="Who pays the invoice")
    amount: float = Field(gt=0)
    currency: str = Field(pattern=r"^[A-Z]{3}$", description="An ISO 4217 code, such as EUR")


class Invoice(BaseModel):
    """An invoice, as POST /invoices and GET /invoices/{id} return it."""

    id: str
    status: Literal["open"]
    bill_to: str = Field(serialization_alias="billTo")
    amount: float
    currency: str


class Invoices:
    """The invoices, oldest first."""

    def __init__(self) -> None:
        self._all: list[Invoice] = []
        self._lock = threading.Lock()

    def create(self, new: InvoiceCreate) -> Invoice:
        """Creates an invoice. Posting the same thing twice creates two."""
        with self._lock:
            invoice = Invoice(
                id=f"inv_{len(self._all) + 1:04d}",
                status="open",
                bill_to=new.bill_to,
                amount=new.amount,
                currency=new.currency,
            )
            self._all.append(invoice)
            return invoice

    def get(self, invoice_id: str) -> Invoice | None:
        """One invoice, or None."""
        with self._lock:
            return next((i for i in self._all if i.id == invoice_id), None)

    def list(self) -> list[Invoice]:
        """Every invoice, newest first."""
        with self._lock:
            return list(reversed(self._all))
