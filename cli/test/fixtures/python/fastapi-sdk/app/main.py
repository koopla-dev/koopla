"""The refunds app's server."""

from fastapi import FastAPI

from app.koopla import Refund, app
from koopla.fastapi import router

api = FastAPI(title="refunds")
api.include_router(router(app))


@api.get("/refunds/{refund_id}")
def get_refund(refund_id: str) -> Refund:
    return Refund(id=refund_id, order_id="ord_1")
