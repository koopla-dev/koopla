"""Orders: the shop's backend."""

from typing import Any, Literal

from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="orders")


class OrderLine(BaseModel):
    sku: str
    quantity: int


class NewOrder(BaseModel):
    lines: list[OrderLine]
    note: str | None = None


class Order(BaseModel):
    """An order, as the shop keeps it."""

    id: str
    status: Literal["open", "paid"]
    lines: list[OrderLine]


ORDERS: dict[str, Any] = {}


@app.get("/orders/{order_id}")
def get_order(order_id: str) -> Any:
    return ORDERS[order_id]


@app.post("/orders")
def create_order(order: NewOrder) -> Order:
    """Place an order."""
    created = Order(id=f"ord_{len(ORDERS) + 1}", status="open", lines=order.lines)
    ORDERS[created.id] = created
    return created


@app.get("/orders")
def list_orders(limit: int = 20) -> list[Order]:
    return list(ORDERS.values())[:limit]


@app.delete("/orders/{order_id}")
def delete_order(order_id: str) -> None:
    ORDERS.pop(order_id, None)
