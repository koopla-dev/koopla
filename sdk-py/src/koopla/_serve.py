"""serve and aserve: the HTTP steps 2 to 4 of ADR-0011 §5, then the call (ADR-0033 §6).

They take a request's raw body and headers, so any framework can call them.
Step 1, the method, is the framework's: each integration registers POST only.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal, Protocol, cast

from koopla_spec.callsig import Refused, VerifyCode, VerifyResult, verify

from koopla import _call
from koopla._call import Answered, Ready, Replayed
from koopla._errors import KooplaError

if TYPE_CHECKING:
    import logging
    from collections.abc import Awaitable, Callable, Coroutine, Mapping, Sequence

    from koopla._call import Calls
    from koopla._manifest import Contract
    from koopla._runtime import Runtime

MAX_BODY_BYTES: Final = _call.MAX_BODY_BYTES
"""The largest body served. An integration reads at most one byte more, so serve answers 413."""


@dataclass(frozen=True)
class Answer:
    """What to send back to the hub: a status, headers and a body."""

    status: int
    headers: Mapping[str, str]
    body: bytes


class CallKeys(Protocol):
    """The hub's public keys, which the app fetches again when none verifies."""

    def current(self) -> Sequence[str]:
        """The keys fetched last."""
        ...

    async def refresh(self) -> bool:
        """Fetches the keys again. False when it may not yet, or can't."""
        ...


class Connection(Protocol):
    """What serving needs from a connected app."""

    @property
    def contract(self) -> Contract:
        """koopla.json, checked."""
        ...

    @property
    def keys(self) -> CallKeys:
        """The hub's call keys."""
        ...


ProblemCode = Literal["not_connected", "too_large", "signature_invalid", "call_replayed"]
"""The codes spec/problem-codes.json lists for apps, except the framework's method_not_allowed."""


class Server:
    """Serves one app's calls over HTTP."""

    def __init__(  # noqa: PLR0913, PLR0917 - the collaborators the app wires in
        self,
        app: str,
        calls: Calls,
        connection: Callable[[], Coroutine[object, object, Connection]],
        runtime: Runtime,
        logger: logging.Logger,
        wall: Callable[[], float],
    ) -> None:
        self._app = app
        self._wall = wall
        self._calls = calls
        self._connection = connection
        self._runtime = runtime
        self._logger = logger

    def serve(self, body: bytes, headers: Mapping[str, str]) -> Answer:
        """Serves a call from sync code. A sync handler runs in this thread, an async one on the I/O loop."""
        # 2. The connection.
        try:
            connection = self._runtime.run_sync(self._connection(), self._logger)
        except KooplaError as err:
            return self._not_connected(err)

        # 3. The body's size, and 4. the signature, before the body is parsed.
        if len(body) > MAX_BODY_BYTES:
            return _too_large()
        verified = self._verify(connection, headers, body)
        if _no_match(verified) and self._runtime.run_sync(connection.keys.refresh(), self._logger):
            verified = self._verify(connection, headers, body)
        if isinstance(verified, Refused):
            return _signature_invalid(verified)

        # 5 to 11: the call.
        prepared = self._calls.prepare(body, connection.contract)
        if not isinstance(prepared, Ready):
            return _prepared_answer(prepared)
        try:
            if prepared.is_async:
                result = self._runtime.run_sync(_awaitable(prepared), self._logger)
            else:
                result = prepared.action.handler(*prepared.args())
        except Exception as err:  # noqa: BLE001 - any failure is the call's -32603
            return _ok(self._calls.failed(prepared, err))
        return _ok(self._calls.finish(prepared, result, connection.contract))

    async def aserve(self, body: bytes, headers: Mapping[str, str]) -> Answer:
        """Serves a call from async code. An async handler runs in this task, a sync one in a thread."""
        # 2. The connection.
        try:
            connection = await self._runtime.arun(self._connection())
        except KooplaError as err:
            return self._not_connected(err)

        # 3 and 4.
        if len(body) > MAX_BODY_BYTES:
            return _too_large()
        verified = self._verify(connection, headers, body)
        if _no_match(verified) and await self._runtime.arun(connection.keys.refresh()):
            verified = self._verify(connection, headers, body)
        if isinstance(verified, Refused):
            return _signature_invalid(verified)

        # 5 to 11.
        prepared = self._calls.prepare(body, connection.contract)
        if not isinstance(prepared, Ready):
            return _prepared_answer(prepared)
        try:
            if prepared.is_async:
                result = await _awaitable(prepared)
            else:
                result = await asyncio.to_thread(prepared.action.handler, *prepared.args())
        except Exception as err:  # noqa: BLE001 - any failure is the call's -32603
            return _ok(self._calls.failed(prepared, err))
        return _ok(self._calls.finish(prepared, result, connection.contract))

    def _not_connected(self, err: KooplaError) -> Answer:
        self._logger.error("Can't connect to the hub, so a call was refused with 503", exc_info=err)
        return problem(503, "not_connected", "The app isn't connected to its hub yet.")

    def _verify(
        self, connection: Connection, headers: Mapping[str, str], body: bytes
    ) -> VerifyResult:
        return verify(
            public_keys=connection.keys.current(),
            endpoint=self._app,
            headers=headers,
            body=body,
            now=self._wall(),
        )


def problem(status: int, code: ProblemCode, detail: str, **extra: str) -> Answer:
    """An RFC 9457 problem, like the hub's own. It carries nothing secret."""
    body = {
        "type": f"https://koopla.dev/docs/errors/{code.replace('_', '-')}",
        "title": code,
        "status": status,
        "detail": detail,
        "code": code,
        **extra,
    }
    return Answer(
        status,
        {"content-type": "application/problem+json"},
        json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode(),
    )


def _no_match(result: VerifyResult) -> bool:
    """Whether no key verified, which keys fetched again may fix."""
    return isinstance(result, Refused) and result.code is VerifyCode.NO_MATCHING_SIGNATURE


def _too_large() -> Answer:
    return problem(413, "too_large", f"The body is larger than {MAX_BODY_BYTES} bytes.")


def _signature_invalid(refused: Refused) -> Answer:
    return problem(401, "signature_invalid", refused.message, reason=str(refused.code))


async def _awaitable(ready: Ready) -> object:
    return await cast("Awaitable[object]", ready.action.handler(*ready.args()))


def _prepared_answer(prepared: Answered | Replayed) -> Answer:
    if isinstance(prepared, Replayed):
        return problem(
            409,
            "call_replayed",
            f"Attempt {prepared.attempt} of the call {prepared.id} has already run.",
        )
    return _ok(prepared)


def _ok(answered: Answered) -> Answer:
    return Answer(200, {"content-type": "application/json"}, answered.body)
