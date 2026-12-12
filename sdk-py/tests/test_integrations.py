"""koopla.fastapi and koopla.flask (ADR-0033 §6)."""

from __future__ import annotations

import asyncio
import contextlib
from typing import TYPE_CHECKING, Any

import httpx
import pytest
from conftest import rpc, wait_for
from fastapi import FastAPI
from flask import Flask
from koopla.fastapi import router
from koopla.flask import blueprint

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from koopla import Koopla
    from support.hub import FakeHub


def invoicer(make_app: Callable[..., Koopla]) -> Koopla:
    app = make_app()

    @app.action("create_invoice")
    async def create(params: dict[str, Any]) -> dict[str, Any]:
        return {"id": "inv_1", **params}

    return app


@contextlib.asynccontextmanager
async def fastapi_client(app: Koopla, path: str = "/koopla") -> AsyncIterator[httpx.AsyncClient]:
    """The app mounted in FastAPI, with a lifespan that connects and closes it, served in process."""

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        app.connect()
        yield
        app.close()

    api = FastAPI(lifespan=lifespan)
    api.include_router(router(app, path=path) if path != "/koopla" else router(app))
    async with (
        lifespan_of(api),
        httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://test") as client,
    ):
        client.api = api  # type: ignore[attr-defined]
        yield client


def lifespan_of(api: FastAPI) -> contextlib.AbstractAsyncContextManager[None]:
    return api.router.lifespan_context(api)  # type: ignore[return-value]


@pytest.fixture
def flask_client(make_app: Callable[..., Koopla]) -> tuple[Koopla, Any]:
    app = invoicer(make_app)
    flask_app = Flask(__name__)
    flask_app.register_blueprint(blueprint(app))
    return app, flask_app.test_client()


@pytest.mark.anyio
async def test_fastapi_signed_call(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    app = invoicer(make_app)
    async with fastapi_client(app) as client:
        await asyncio.to_thread(wait_for, lambda: app.connection == "online")
        body = rpc(params={"amount": 1})
        response = await client.post("/koopla", content=body, headers=hub.signed("invoicer", body))
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json()["result"] == {"id": "inv_1", "amount": 1}
    assert app.connection == "closed"


@pytest.mark.anyio
async def test_fastapi_limits(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    async with fastapi_client(invoicer(make_app)) as client:
        body = b" " * (1024 * 1024 + 1)
        response = await client.post("/koopla", content=body, headers=hub.signed("invoicer", body))
        assert response.status_code == 413
        assert response.headers["content-type"] == "application/problem+json"
        refused = await client.get("/koopla")
        assert refused.status_code == 405
        assert refused.headers["allow"] == "POST"


@pytest.mark.anyio
async def test_fastapi_keeps_the_route_out_of_openapi(make_app: Callable[..., Koopla]) -> None:
    async with fastapi_client(invoicer(make_app)) as client:
        assert "/koopla" not in (await client.get("/openapi.json")).json()["paths"]
        assert client.api.url_path_for("koopla") == "/koopla"  # type: ignore[attr-defined]


@pytest.mark.anyio
async def test_fastapi_mounts_at_a_path(hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
    body = rpc()
    async with fastapi_client(invoicer(make_app), "/api/koopla") as client:
        response = await client.post(
            "/api/koopla", content=body, headers=hub.signed("invoicer", body)
        )
    assert response.status_code == 200


def test_flask_signed_call(hub: FakeHub, flask_client: tuple[Koopla, Any]) -> None:
    _, client = flask_client
    body = rpc(params={"amount": 2})
    response = client.post("/koopla", data=body, headers=hub.signed("invoicer", body))
    assert response.status_code == 200
    assert response.get_json()["result"] == {"id": "inv_1", "amount": 2}


def test_flask_limits(hub: FakeHub, flask_client: tuple[Koopla, Any]) -> None:
    _, client = flask_client
    body = b" " * (1024 * 1024 + 1)
    assert (
        client.post("/koopla", data=body, headers=hub.signed("invoicer", body)).status_code == 413
    )
    response = client.get("/koopla")
    assert response.status_code == 405
    assert set(response.headers["allow"].split(", ")) == {"OPTIONS", "POST"}


def test_flask_blueprint_name(make_app: Callable[..., Koopla]) -> None:
    assert blueprint(invoicer(make_app)).name == "koopla"
