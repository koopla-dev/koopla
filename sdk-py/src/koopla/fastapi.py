"""koopla.fastapi: serve the hub's calls from a FastAPI app (ADR-0033 §6).

api.include_router(router(app))      # POST /koopla
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter, Request, Response

from koopla._serve import MAX_BODY_BYTES

if TYPE_CHECKING:
    from koopla import Koopla


def router(app: Koopla, path: str = "/koopla") -> APIRouter:
    """A router with one POST route, named koopla and left out of the OpenAPI document.

    It reads at most 1 MiB and one byte of the body, so a larger one is
    answered 413, then serves the call with app.aserve.
    """

    async def koopla(request: Request) -> Response:
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BODY_BYTES:
                break
        answer = await app.aserve(bytes(body), request.headers)
        return Response(answer.body, status_code=answer.status, headers=dict(answer.headers))

    routes = APIRouter()
    routes.add_api_route(path, koopla, methods=["POST"], name="koopla", include_in_schema=False)
    return routes
