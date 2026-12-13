"""The types the quickstart's sample imports, as koopla.json describes them."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class Model(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class RefundInput(Model):
    order_id: str
    reason: str | None = None


class Refund(Model):
    refund_id: str


class OrderRef(Model):
    id: str


class Customer(Model):
    email: str


class OrderPaid(Model):
    order: OrderRef
    customer: Customer
    total: float = Field(gt=0)
    currency: str
