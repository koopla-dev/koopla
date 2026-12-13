"""The shop, as a Flask factory."""

from typing_extensions import TypedDict

from flask import Flask, request


class Order(TypedDict):
    id: int
    status: str


class Refund(TypedDict):
    order_id: int
    amount: float


def create_app() -> Flask:
    app = Flask(__name__)

    @app.get("/orders/<int:order_id>")
    def get_order(order_id: int) -> Order:
        return {"id": order_id, "status": "open"}

    @app.post("/orders/<int:order_id>/refund")
    def refund_order(order_id: int) -> Refund:
        amount = float(request.get_json()["amount"])
        return {"order_id": order_id, "amount": amount}

    @app.route("/orders/<int:order_id>/note", methods=["PUT", "DELETE"])
    def order_note(order_id: int) -> Order:
        return {"id": order_id, "status": "open"}

    return app
