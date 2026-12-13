"""The shop's refunds, kept in memory."""

from __future__ import annotations

from .schemas import Refund, RefundInput


class Refunds:
    def __init__(self) -> None:
        self.created: list[RefundInput] = []

    def create(self, input: RefundInput) -> Refund:  # noqa: A002 - the sample's name
        self.created.append(input)
        return Refund(refund_id=f"rf_{len(self.created)}")


refunds = Refunds()
