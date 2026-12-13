"""koopla.flask: serve the hub's calls from a Flask app (ADR-0033 §6).

flask_app.register_blueprint(blueprint(app))      # POST /koopla
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from flask import Blueprint, Response, request

from koopla._serve import MAX_BODY_BYTES

if TYPE_CHECKING:
    from koopla import Koopla


def blueprint(app: Koopla, path: str = "/koopla") -> Blueprint:
    """A blueprint named koopla with one POST view.

    It reads at most 1 MiB and one byte of the body, so a larger one is
    answered 413, then serves the call with app.serve.
    """
    routes = Blueprint("koopla", __name__)

    @routes.post(path, endpoint="koopla")
    def koopla() -> Response:
        body = bytearray()
        while len(body) <= MAX_BODY_BYTES:
            chunk = request.stream.read(MAX_BODY_BYTES + 1 - len(body))
            if not chunk:
                break
            body += chunk
        answer = app.serve(bytes(body), dict(request.headers.items()))
        return Response(answer.body, status=answer.status, headers=dict(answer.headers))

    return routes
