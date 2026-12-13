"""The refunds app's contract with other apps."""

from pydantic import BaseModel

from koopla import Call, Koopla

app = Koopla(name="refunds")


class RefundInput(BaseModel):
    order_id: str
    reason: str


class Refund(BaseModel):
    id: str
    order_id: str


class OrderRefunded(BaseModel):
    order_id: str
    refund_id: str


@app.action("refund_order")
def refund_order(input: RefundInput, call: Call) -> Refund:
    """Refund an order in full."""
    return Refund(id=f"ref_{call.id}", order_id=input.order_id)


order_refunded = app.event("order.refunded", OrderRefunded)
