"""One session of a websocket app, with the websockets library (spec §7, ADR-0031 §2, ADR-0033 §7).

The connection it opens to its hub, the frames on it, its keep-alive and what
its close means. It runs on the SDK's I/O loop only.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake, InvalidStatus, InvalidURI
from websockets.typing import Subprotocol

from koopla._call import MAX_BODY_BYTES
from koopla._errors import ForbiddenError, UnauthenticatedError

if TYPE_CHECKING:
    import logging
    from collections.abc import Awaitable, Callable

    from websockets.asyncio.client import ClientConnection

    from koopla._errors import HubUnreachableError, KooplaError

SUBPROTOCOL: Final = Subprotocol("koopla.v1")
"""The subprotocol the app offers (spec §7)."""


@dataclass(frozen=True)
class Timing:
    """How often the app pings its hub, how long it waits for the answer, and for the handshake."""

    ping_s: float = 30.0
    ping_timeout_s: float = 10.0
    open_timeout_s: float = 10.0


@dataclass(frozen=True)
class SessionEnd:
    """How a session ended."""

    error: KooplaError | None
    """Why it ended, or None when the app closed it."""
    fatal: bool
    """Whether it may not be opened again until the token or manifest changes."""
    answered_ping: bool = False
    """Whether the hub answered one of its pings."""


@dataclass(frozen=True)
class SessionOptions:
    """What a session needs from the app."""

    url: str
    token: str
    logger: logging.Logger
    timing: Timing
    unreachable: Callable[[str], HubUnreachableError]
    """Builds the error for a hub that didn't answer as it should."""
    refused: Callable[[int, str], KooplaError]
    """Builds the error for a refused handshake from its status and body."""
    on_call: Callable[[bytes], Awaitable[bytes | None]]
    """Runs a call frame. It returns the answer, or None when nothing answers. It is cancelled when the session ends."""


class Session:
    """One open connection to the hub."""

    def __init__(self, ws: ClientConnection, options: SessionOptions) -> None:
        self._ws = ws
        self._options = options
        self.ended: asyncio.Future[SessionEnd] = asyncio.get_running_loop().create_future()
        """Done once, when the session ends, however it ends."""
        self._open = True
        self._answered_ping = False
        self._pings = 0
        self._pending_ping: str | None = None
        self._pong = asyncio.Event()
        self._tasks: set[asyncio.Task[None]] = set()
        self._calls: set[asyncio.Task[None]] = set()

    @classmethod
    async def open(cls, options: SessionOptions) -> Session:
        """Opens a session: the handshake with the app's token and koopla.v1.

        Raises:
            KooplaError: for a refused handshake, mapped from the hub's problem.
            HubUnreachableError: when the handshake fails or takes longer than
                timing.open_timeout_s.
        """
        try:
            ws = await connect(
                options.url,
                additional_headers={"Authorization": f"Bearer {options.token}"},
                subprotocols=[SUBPROTOCOL],
                open_timeout=options.timing.open_timeout_s,
                # ADR-0031 has one keep-alive: the app's JSON-RPC ping.
                ping_interval=None,
                max_size=MAX_BODY_BYTES,
            )
        except InvalidStatus as err:
            body = err.response.body or b""
            raise options.refused(
                err.response.status_code, body.decode("utf-8", "replace")
            ) from None
        except TimeoutError as err:
            why = f"its WebSocket didn't open within {options.timing.open_timeout_s:g} seconds"
            raise options.unreachable(why) from err
        except (OSError, InvalidHandshake, InvalidURI) as err:
            why = f"its WebSocket handshake failed: {err}"
            raise options.unreachable(why) from err
        if ws.subprotocol != SUBPROTOCOL:
            await ws.close(1002)
            why = f"it didn't accept the {SUBPROTOCOL} subprotocol"
            raise options.unreachable(why)
        session = cls(ws, options)
        session._spawn(session._read())
        session._spawn(session._keep_alive())
        return session

    def close(self) -> None:
        """Closes the session from the app's side, with 1000."""
        self._end(SessionEnd(None, fatal=False), 1000)

    def _spawn(self, coro: Awaitable[None], tasks: set[asyncio.Task[None]] | None = None) -> None:
        held = self._tasks if tasks is None else tasks
        task = asyncio.ensure_future(coro)
        held.add(task)
        task.add_done_callback(held.discard)

    async def _read(self) -> None:
        try:
            async for message in self._ws:
                self._frame(message)
        except ConnectionClosed:
            pass
        # The protocol's, which websockets 14 has; its connection gained them later.
        code = self._ws.protocol.close_code
        self._end(
            _close_meaning(
                1006 if code is None else code, self._ws.protocol.close_reason or "", self._options
            ),
            None,
        )

    async def _keep_alive(self) -> None:
        timing = self._options.timing
        while True:
            await asyncio.sleep(timing.ping_s)
            self._pings += 1
            self._pending_ping = f"ping_{self._pings}"
            self._pong.clear()
            try:
                await self._ws.send(
                    json.dumps({"jsonrpc": "2.0", "id": self._pending_ping, "method": "ping"})
                )
                await asyncio.wait_for(self._pong.wait(), timing.ping_timeout_s)
            except ConnectionClosed:
                return
            except TimeoutError:
                why = f"it didn't answer a ping within {timing.ping_timeout_s:g} seconds"
                self._end(SessionEnd(self._options.unreachable(why), fatal=False), 1000)
                return

    def _frame(self, message: str | bytes) -> None:
        """A frame from the hub: the answer to a ping, or a call."""
        logger = self._options.logger
        if isinstance(message, bytes):
            logger.warning("The hub sent a binary frame, which the app dropped")
            return
        parsed = _object(message)
        if parsed is not None and "method" not in parsed:
            if self._pending_ping is not None and parsed.get("id") == self._pending_ping:
                self._pending_ping = None
                self._answered_ping = True
                self._pong.set()
            else:
                logger.warning(
                    "The hub sent a response to no ping in flight, which the app dropped"
                )
            return
        # Every request from the hub is a call, even to an action named ping.
        self._spawn(self._call(message.encode()), self._calls)

    async def _call(self, body: bytes) -> None:
        logger = self._options.logger
        try:
            answer = await self._options.on_call(body)
        except Exception:
            logger.exception("A call failed in the SDK")
            return
        if answer is None:
            return
        if not self._open:
            logger.warning(
                "A call's answer was dropped: its connection closed first, and the hub recorded it as interrupted"
            )
            return
        try:
            await self._ws.send(answer.decode())
        except ConnectionClosed:
            logger.warning(
                "A call's answer was dropped: its connection closed first, and the hub recorded it as interrupted"
            )

    def _end(self, end: SessionEnd, code: int | None) -> None:
        """Ends the session once, closing the socket with code when given."""
        if not self._open:
            return
        self._open = False
        for task in self._calls:
            task.cancel()
        current = asyncio.current_task()
        for task in self._tasks:
            if task is not current:
                task.cancel()
        if code is not None:
            closing = asyncio.ensure_future(self._ws.close(code))
            _CLOSING.add(closing)
            closing.add_done_callback(_CLOSING.discard)
        self.ended.set_result(SessionEnd(end.error, end.fatal, self._answered_ping))


# Closes still running after their session ended, so they aren't collected.
_CLOSING: Final[set[asyncio.Future[None]]] = set()


def _close_meaning(code: int, reason: str, options: SessionOptions) -> SessionEnd:
    """What the hub's close code means for the app (spec §7, ADR-0031 §2)."""
    said = f": {reason}" if reason else ""
    match code:
        case 4001:
            return SessionEnd(UnauthenticatedError(), fatal=True)
        case 4003:
            detail = (
                f"The hub closed the connection: this app may no longer keep one{said}. "
                "Check that its token has actions:serve and that koopla.json's transport is websocket."
            )
            return SessionEnd(ForbiddenError(None, detail), fatal=True)
        case 1002 | 1003 | 1009:
            options.logger.error(
                "The hub closed the connection with %d, which is a bug in the SDK or the hub",
                code,
                extra={"koopla": {"code": code, "reason": reason}},
            )
            return SessionEnd(
                options.unreachable(f"it closed the connection with {code}{said}"), fatal=False
            )
        case 1006:
            return SessionEnd(options.unreachable("the connection was lost"), fatal=False)
        case _:
            return SessionEnd(
                options.unreachable(f"it closed the connection with {code}{said}"), fatal=False
            )


def _object(text: str) -> dict[str, object] | None:
    try:
        value = json.loads(text)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None
