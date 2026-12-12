"""The invoicer's invoices, in memory. A real invoicer keeps them in its database; the example forgets them when it stops."""

from __future__ import annotations

import threading
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field
from pydantic.alias_generators import to_camel


class _Model(BaseModel):
    # camelCase on the wire and in koopla.json, snake_case in the code.
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class CreateInvoiceInput(_Model):
    """What create_invoice takes."""

    bill_to: EmailStr = Field(description="Who pays the invoice")
    amount: float = Field(gt=0)
    currency: str = Field(pattern=r"^[A-Z]{3}$", description="An ISO 4217 code, such as EUR")


class Invoice(_Model):
    """An invoice, as create_invoice returns it and GET /invoices lists it."""

    id: str
    status: Literal["open"]
    bill_to: str
    amount: float
    currency: str


class Invoices:
    """The invoices, keyed by the call that created each one.

    The hub sends the same call id on every retry, so a retried call gets the
    first invoice back and creates no second one.
    """

    def __init__(self) -> None:
        self._by_call: dict[str, Invoice] = {}
        self._lock = threading.Lock()

    def create(self, input: CreateInvoiceInput, call_id: str) -> Invoice:  # noqa: A002 - the SDK's name for an action's input
        """Creates the invoice for a call, or returns the one it already created."""
        with self._lock:
            created = self._by_call.get(call_id)
            if created is not None:
                return created
            invoice = Invoice(
                id=f"inv_{len(self._by_call) + 1:04d}",
                status="open",
                bill_to=input.bill_to,
                amount=input.amount,
                currency=input.currency,
            )
            self._by_call[call_id] = invoice
            return invoice

    def list(self) -> list[Invoice]:
        """Every invoice, newest first."""
        with self._lock:
            return list(reversed(self._by_call.values()))


invoices = Invoices()
