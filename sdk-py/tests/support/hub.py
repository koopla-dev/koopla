"""A fake hub for the SDK's tests (ADR-0033 §14).

An HTTP and WebSocket server on a free port, in its own thread, with the
endpoints the SDK calls, a key that signs calls as the hub does, and the
socket route websocket apps open. Every method is safe to call from any
thread: tests are sync, and the app runs on its own thread too.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import queue
import threading
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal, TypeVar

import uvicorn
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)
from koopla_spec.callsig import sign
from starlette.applications import Starlette
from starlette.responses import JSONResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

if TYPE_CHECKING:
    from collections.abc import Coroutine

    from starlette.requests import Request

T = TypeVar("T")

Endpoint = Literal["manifests", "call-keys", "heartbeat", "events"]


@dataclass(frozen=True)
class KeyPair:
    """A key pair in Standard Webhooks' text form."""

    secret_key: str
    public_key: str


def new_key_pair() -> KeyPair:
    key = Ed25519PrivateKey.generate()
    seed = key.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption())
    public = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return KeyPair(
        "whsk_" + base64.b64encode(seed).decode(), "whpk_" + base64.b64encode(public).decode()
    )


@dataclass(frozen=True)
class Received:
    """One request the fake hub received."""

    method: str
    path: str
    authorization: str | None
    content_type: str | None
    body: object


@dataclass(frozen=True)
class Reply:
    """How the fake hub answers one endpoint: a JSON body, or raw text."""

    status: int
    body: object = None
    raw: str | None = None
    content_type: str = "application/problem+json"


HANG = "hang"
"""An answer that never comes, for timeouts."""


@dataclass(frozen=True)
class Upgrade:
    """One handshake on the socket route, accepted or not."""

    path: str
    authorization: str | None
    protocols: tuple[str, ...]


@dataclass(frozen=True)
class Close:
    code: int
    reason: str


class FakeSocket:
    """An open connection from a websocket app, as the hub sees it."""

    def __init__(self, hub: FakeHub, path: str, ws: WebSocket) -> None:
        self.path = path
        self.frames: list[object] = []
        """Every frame the app sent, parsed, pings included."""
        self._hub = hub
        self._ws = ws
        self._answers: queue.Queue[object] = queue.Queue()
        self._closed: queue.Queue[Close] = queue.Queue()
        self.close_result: Close | None = None
        self._stop = asyncio.Event()

    def answers(self) -> list[object]:
        """The frames that aren't pings: the app's answers."""
        return [f for f in self.frames if not _is_ping(f)]

    def pings(self) -> list[object]:
        return [f for f in self.frames if _is_ping(f)]

    def send(self, text: str, timeout: float = 5) -> object:
        """Sends a text frame, and returns the next answer that isn't a ping."""
        self.send_only(text)
        return self.next_answer(timeout)

    def next_answer(self, timeout: float = 5) -> object:
        return self._answers.get(timeout=timeout)

    def send_only(self, data: str | bytes) -> None:
        if isinstance(data, bytes):
            self._hub.run(self._ws.send_bytes(data))
        else:
            self._hub.run(self._ws.send_text(data))

    def close(self, code: int, reason: str = "") -> None:
        """Closes the connection as the hub would, with a code."""
        self._hub.run(self._ws.close(code, reason))

    def drop(self) -> None:
        """Ends the connection without a close frame, as a lost network does."""
        self._hub.run(self._abort())

    def closed(self, timeout: float = 5) -> Close:
        """Waits until the connection closes, from either side."""
        if self.close_result is None:
            self.close_result = self._closed.get(timeout=timeout)
        return self.close_result

    async def _abort(self) -> None:
        # uvicorn's protocol object is behind the ASGI receive callable.
        protocol = getattr(self._ws._receive, "__self__", None)
        transport = getattr(protocol, "transport", None)
        if isinstance(transport, asyncio.Transport):
            transport.abort()
        self._stop.set()

    async def _serve(self) -> None:
        receiving = asyncio.ensure_future(self._receive())
        stopping = asyncio.ensure_future(self._stop.wait())
        await asyncio.wait({receiving, stopping}, return_when=asyncio.FIRST_COMPLETED)
        receiving.cancel()
        stopping.cancel()

    async def _receive(self) -> None:
        while True:
            try:
                message = await self._ws.receive()
            except (WebSocketDisconnect, RuntimeError):
                self._closed.put(Close(1006, ""))
                return
            if message["type"] == "websocket.disconnect":
                self._closed.put(Close(message.get("code", 1005), message.get("reason") or ""))
                return
            text = message.get("text")
            if text is None:
                continue
            frame = json.loads(text)
            self.frames.append(frame)
            if _is_ping(frame):
                if self._hub.answer_pings:
                    await self._ws.send_text(
                        json.dumps({"jsonrpc": "2.0", "id": frame["id"], "result": {}})
                    )
                continue
            self._answers.put(frame)


@dataclass
class FakeHub:
    url: str
    keys: KeyPair
    public_keys: list[str]
    received: list[Received] = field(default_factory=list)
    answers: dict[Endpoint, Reply | str] = field(default_factory=dict)
    """How each endpoint answers, instead of its success."""
    upgrades: list[Upgrade] = field(default_factory=list)
    sockets: list[FakeSocket] = field(default_factory=list)
    refuse_upgrades: Reply | None = None
    """The answer a handshake is refused with, or None to accept it."""
    answer_pings: bool = True
    _loop: asyncio.AbstractEventLoop | None = None
    _server: uvicorn.Server | None = None
    _thread: threading.Thread | None = None
    _new_sockets: queue.Queue[FakeSocket] = field(default_factory=queue.Queue)
    _released: asyncio.Event = field(default_factory=asyncio.Event)

    @classmethod
    def start(cls) -> FakeHub:
        keys = new_key_pair()
        hub = cls(url="", keys=keys, public_keys=[keys.public_key])
        app = Starlette(
            routes=[
                Route("/api/v1/manifests", hub._manifests, methods=["POST"]),
                Route("/api/v1/call-keys", hub._call_keys, methods=["GET"]),
                Route("/api/v1/apps/{app}/heartbeat", hub._heartbeat, methods=["POST"]),
                Route("/api/v1/apps/{app}/events", hub._events, methods=["POST"]),
                WebSocketRoute("/api/v1/apps/{app}/socket", hub._socket),
            ]
        )
        config = uvicorn.Config(
            app,
            host="127.0.0.1",
            port=0,
            log_level="critical",
            ws="websockets-sansio",
            lifespan="off",
        )
        server = uvicorn.Server(config)
        started = threading.Event()

        def run() -> None:
            loop = asyncio.new_event_loop()
            hub._loop = loop
            started.set()
            loop.run_until_complete(server.serve())
            loop.close()

        hub._server = server
        hub._thread = threading.Thread(target=run, name="fake-hub", daemon=True)
        hub._thread.start()
        started.wait()
        deadline = time.monotonic() + 5
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.01)
        port = server.servers[0].sockets[0].getsockname()[1]
        hub.url = f"http://127.0.0.1:{port}"
        return hub

    def stop(self) -> None:
        if self._server is not None and self._thread is not None:
            for s in self.sockets:
                with contextlib.suppress(Exception):
                    s.drop()
            # Requests that hang end before the server does, so no task is left pending.
            if self._loop is not None:
                self._loop.call_soon_threadsafe(self._released.set)
            self._server.should_exit = True
            self._thread.join(5)

    def run(self, coro: Coroutine[object, object, T], timeout: float = 5) -> T:
        """Runs a coroutine on the hub's loop and waits for it."""
        assert self._loop is not None
        return asyncio.run_coroutine_threadsafe(coro, self._loop).result(timeout)

    def requests(self, endpoint: Endpoint) -> list[Received]:
        return [r for r in self.received if _endpoint_of(r.path) == endpoint]

    def sequence(self) -> list[Endpoint | None]:
        return [_endpoint_of(r.path) for r in self.received]

    def next_socket(self, timeout: float = 5) -> FakeSocket:
        """The next connection the hub accepts."""
        return self._new_sockets.get(timeout=timeout)

    def signed(  # noqa: PLR0913 - the parts of a call a test changes
        self,
        app: str,
        body: bytes,
        *,
        call_id: str = "call_8f2k1",
        timestamp: int | None = None,
        endpoint: str | None = None,
        secret_key: str | None = None,
    ) -> dict[str, str]:
        """The headers the hub sends a call to app with."""
        return {
            "content-type": "application/json",
            **sign(
                secret_key=secret_key or self.keys.secret_key,
                endpoint=endpoint or app,
                call_id=call_id,
                timestamp=int(time.time()) if timestamp is None else timestamp,
                body=body,
            ),
        }

    async def _record(self, request: Request) -> Reply | str | None:
        raw = await request.body()
        try:
            body: object = json.loads(raw) if raw else None
        except ValueError:
            body = raw.decode()
        self.received.append(
            Received(
                request.method,
                request.scope["raw_path"].decode(),
                request.headers.get("authorization"),
                request.headers.get("content-type"),
                body,
            )
        )
        endpoint = _endpoint_of(request.url.path)
        return None if endpoint is None else self.answers.get(endpoint)

    async def _answer(self, request: Request, success: Response) -> Response:
        reply = await self._record(request)
        if reply is None:
            return success
        if reply == HANG:
            await self._released.wait()
            return Response("The fake hub stopped.", status_code=503, media_type="text/plain")
        assert isinstance(reply, Reply)
        if reply.raw is not None:
            return Response(reply.raw, status_code=reply.status, media_type=reply.content_type)
        return JSONResponse(reply.body, status_code=reply.status, media_type=reply.content_type)

    async def _manifests(self, request: Request) -> Response:
        return await self._answer(
            request, JSONResponse({"app": "?", "version": "?"}, status_code=201)
        )

    async def _call_keys(self, request: Request) -> Response:
        keys = [{"publicKey": k, "createdAt": "2026-12-01T09:00:00.000Z"} for k in self.public_keys]
        return await self._answer(request, JSONResponse({"keys": keys}))

    async def _heartbeat(self, request: Request) -> Response:
        return await self._answer(request, Response(status_code=204))

    async def _events(self, request: Request) -> Response:
        receipt = {
            "id": f"evt_{len(self.requests('events')):026d}",
            "receivedAt": "2026-12-12T10:00:00.000Z",
        }
        return await self._answer(request, JSONResponse(receipt, status_code=202))

    async def _socket(self, ws: WebSocket) -> None:
        protocols = ws.scope.get("subprotocols", [])
        self.upgrades.append(
            Upgrade(ws.url.path, ws.headers.get("authorization"), tuple(protocols))
        )
        refused = self.refuse_upgrades
        if refused is not None:
            await ws.send_denial_response(
                JSONResponse(
                    refused.body, status_code=refused.status, media_type=refused.content_type
                )
            )
            return
        await ws.accept(subprotocol="koopla.v1" if "koopla.v1" in protocols else None)
        fake = FakeSocket(self, ws.url.path, ws)
        self.sockets.append(fake)
        self._new_sockets.put(fake)
        await fake._serve()


def _is_ping(frame: object) -> bool:
    return isinstance(frame, dict) and frame.get("method") == "ping"


def _endpoint_of(path: str) -> Endpoint | None:
    if path == "/api/v1/manifests":
        return "manifests"
    if path == "/api/v1/call-keys":
        return "call-keys"
    if path.endswith("/heartbeat"):
        return "heartbeat"
    if path.endswith("/events"):
        return "events"
    return None
