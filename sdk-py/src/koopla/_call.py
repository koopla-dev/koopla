"""One of the hub's calls, whatever carried it: steps 5 to 11 of ADR-0011 §5.

serve and aserve run them after their HTTP steps, and a websocket app's
session runs them on each call frame (ADR-0033 §6, §7). Running the handler
is the transport's: where it runs depends on what carried the call and
whether it is async (ADR-0033 §5), so a call is prepared, then its handler
runs, then it is finished.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from koopla_spec.validate import (
    Code,
    Problem,
    action_input,
    action_output,
    check_call,
    event_payload,
)

from koopla._errors import ActionError, PayloadInvalidError
from koopla._types import Parsed, Signature, dump, parse

if TYPE_CHECKING:
    import logging
    from collections.abc import Callable, Mapping, Sequence

    from koopla._manifest import Contract
    from koopla._replay import ReplayCache
    from koopla._types import CodeType

MAX_BODY_BYTES: Final = 1024 * 1024
"""The largest message the app takes, and the largest it answers with."""

PARSE_ERROR: Final = -32700
INVALID_REQUEST: Final = -32600
METHOD_NOT_FOUND: Final = -32601
INVALID_PARAMS: Final = -32602
INTERNAL_ERROR: Final = -32603


@dataclass(frozen=True)
class Call:
    """One call of an action, as its handler sees it."""

    id: str
    """The call's id, the same on every attempt (spec §7)."""
    attempt: int
    """1 on the first try, then one more on each retry."""
    rule: str | None
    """The rule that made the call."""
    event: str | None
    """The id of the event that triggered the rule."""


@dataclass(frozen=True, eq=False)
class Action:
    """A declared action: its name, its types in code and its handler."""

    name: str
    input: object
    """The input's type, which parses each call's params."""
    output: object | None
    """The handler's return annotation, if it has one."""
    handler: Callable[..., object]
    signature: Signature = field(repr=False)


@dataclass(frozen=True)
class Answered:
    """A JSON-RPC response to send back, as compact UTF-8 JSON."""

    body: bytes


@dataclass(frozen=True)
class Replayed:
    """The attempt has already run here, so nothing runs and nothing answers."""

    id: str
    attempt: int


@dataclass(frozen=True)
class Ready:
    """A call that passed every check: its handler may run."""

    action: Action
    value: object
    call: Call

    @property
    def is_async(self) -> bool:
        """Whether the handler is an `async def`."""
        return self.action.signature.is_async

    def args(self) -> tuple[object, ...]:
        """What the handler takes: (input) or (input, call)."""
        return (self.value, self.call) if self.action.signature.takes_call else (self.value,)


Prepared = Answered | Replayed | Ready


class Calls:
    """Runs one app's calls. One per app, so its replay cache sees every call."""

    def __init__(
        self, app: str, actions: Mapping[str, Action], logger: logging.Logger, replays: ReplayCache
    ) -> None:
        self._app = app
        self._actions = actions
        self._logger = logger
        self._replays = replays

    def prepare(self, body: bytes, contract: Contract) -> Prepared:  # noqa: PLR0911 - one answer per step
        """Steps 5 to 9, and the replay record of step 10. It does no I/O."""
        # 5. JSON.
        try:
            doc: object = json.loads(body.decode("utf-8-sig"), parse_constant=_refuse_constant)
        except ValueError:
            return _rpc_error(None, PARSE_ERROR, "Parse error: the body isn't JSON.")

        # 6. A JSON-RPC request.
        problems = _call_problems(doc)
        if problems:
            call_id = doc.get("id") if isinstance(doc, dict) else None
            return _rpc_error(
                call_id if isinstance(call_id, str) else None,
                INVALID_REQUEST,
                "Invalid request.",
                {"problems": [_problem_json(p) for p in problems]},
            )
        request: dict[str, Any] = doc  # type: ignore[assignment]  # check_call passed it
        call_id, method, meta = request["id"], request["method"], request["meta"]
        attempt = meta["attempt"]

        # 7. Replays.
        if self._replays.has(call_id, attempt):
            return Replayed(call_id, attempt)

        # 8. The action.
        action = self._actions.get(method)
        if action is None:
            return _rpc_error(
                call_id, METHOD_NOT_FOUND, f"Method not found: {self._app} has no action {method}."
            )

        # 9. The input: the contract, then the code's type.
        refused = contract.check(action_input(method), request["params"])
        if refused:
            return _rpc_error(
                call_id,
                INVALID_PARAMS,
                "Invalid params.",
                {"problems": [_problem_json(p) for p in refused]},
            )
        parsed = parse(action.signature.input, request["params"])
        if not isinstance(parsed, Parsed):
            self._logger.warning(
                "The code's type for %s refused an input that koopla.json's contract accepts",
                method,
                extra={
                    "koopla": {"call": call_id, "action": method, "problems": _locations(parsed)}
                },
            )
            return _rpc_error(
                call_id,
                INVALID_PARAMS,
                "Invalid params.",
                {"problems": [_problem_json(p) for p in parsed]},
            )

        # 10. The handler runs once per attempt.
        if not self._replays.add(call_id, attempt):
            return Replayed(call_id, attempt)
        return Ready(
            action, parsed.value, Call(call_id, attempt, meta.get("rule"), meta.get("event"))
        )

    def finish(self, ready: Ready, result: object, contract: Contract) -> Answered:
        """Step 11: the output, dumped by its type, sent even when it breaks the contract."""
        method, call_id = ready.action.name, ready.call.id
        try:
            sent = None if result is None else dump(ready.action.signature.output, result)
        except ValueError:
            self._log_unsendable(ready, "can't be turned into JSON")
            return _rpc_error(call_id, INTERNAL_ERROR, "Internal error.")
        answer = self._answer(ready, {"result": sent})
        if answer is not None:
            problems = contract.check(action_output(method), sent)
            if problems:
                self._logger.warning(
                    "The action %s's output breaks koopla.json's contract. "
                    "It was sent, and the hub records it as output_invalid",
                    method,
                    extra={
                        "koopla": {
                            "call": call_id,
                            "action": method,
                            "problems": _locations(problems),
                        }
                    },
                )
            return answer
        return _rpc_error(call_id, INTERNAL_ERROR, "Internal error.")

    def failed(self, ready: Ready, error: Exception) -> Answered:
        """Step 10's failure: an ActionError's answer, or -32603 without the exception's text."""
        if isinstance(error, ActionError):
            body: dict[str, object] = {"code": error.code, "message": error.message}
            if error.data is not None:
                body["data"] = error.data
            answer = self._answer(ready, {"error": body})
            if answer is not None:
                return answer
        else:
            self._logger.error(
                "The action %s failed",
                ready.action.name,
                exc_info=error,
                extra={
                    "koopla": {
                        "call": ready.call.id,
                        "action": ready.action.name,
                        "attempt": ready.call.attempt,
                    }
                },
            )
        return _rpc_error(ready.call.id, INTERNAL_ERROR, "Internal error.")

    def _answer(self, ready: Ready, outcome: Mapping[str, object]) -> Answered | None:
        """The response, or None when it can't be sent: not JSON, or over 1 MiB."""
        try:
            body = _encode({"jsonrpc": "2.0", "id": ready.call.id, **outcome})
        except (ValueError, TypeError):
            self._log_unsendable(ready, "can't be turned into JSON")
            return None
        if len(body) > MAX_BODY_BYTES:
            self._log_unsendable(ready, f"is larger than {MAX_BODY_BYTES} bytes")
            return None
        return Answered(body)

    def _log_unsendable(self, ready: Ready, why: str) -> None:
        self._logger.error(
            "The action %s's answer %s",
            ready.action.name,
            why,
            extra={
                "koopla": {
                    "call": ready.call.id,
                    "action": ready.action.name,
                    "attempt": ready.call.attempt,
                }
            },
        )


def payload_value(event: str, code: CodeType, payload: object, contract: Contract) -> object:
    """An event's payload as it is sent: the code's type, then dumped by alias, then the contract (ADR-0033 §3).

    Raises:
        PayloadInvalidError: when the type or the contract refuses it, or it
            can't be turned into JSON.
    """
    parsed = parse(code, payload)
    if not isinstance(parsed, Parsed):
        raise PayloadInvalidError(event, parsed)
    try:
        sent = dump(code, parsed.value)
        _encode(sent)
    except (ValueError, TypeError) as err:
        raise PayloadInvalidError(
            event, [Problem(Code.SCHEMA, "", f"the payload can't be sent as JSON: {err}")]
        ) from None
    problems = contract.check(event_payload(event), sent)
    if problems:
        raise PayloadInvalidError(event, problems)
    return sent


def _refuse_constant(name: str) -> object:
    """NaN and Infinity aren't JSON, as JavaScript reads it."""
    msg = f"{name} isn't JSON"
    raise ValueError(msg)


def _encode(value: object) -> bytes:
    """Compact UTF-8 JSON, refusing NaN and Infinity, as JavaScript writes it."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def _call_problems(doc: object) -> list[Problem]:
    """A request's problems: check_call's, or that it is a response."""
    problems = check_call(doc)
    if problems or (isinstance(doc, dict) and "method" in doc):
        return problems
    return [Problem(Code.SCHEMA, "", "the message is a response, not a request")]


def _problem_json(p: Problem) -> dict[str, str]:
    return {"code": str(p.code), "at": p.at, "message": p.message}


def _locations(problems: Sequence[Problem]) -> list[dict[str, str]]:
    """Where problems are and what kind, without the values: logs carry no body."""
    return [{"at": p.at, "code": str(p.code)} for p in problems]


def _rpc_error(call_id: str | None, code: int, message: str, data: object = None) -> Answered:
    error: dict[str, object] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return Answered(_encode({"jsonrpc": "2.0", "id": call_id, "error": error}))
