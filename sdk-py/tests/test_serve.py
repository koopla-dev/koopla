"""serve and aserve: ADR-0011 §5's steps 2 to 11 (ADR-0033 §6, §14)."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import math
import threading
from typing import TYPE_CHECKING, Any

import pytest
from conftest import FAST, body_of, koopla_records, manifest, rpc
from koopla import ActionError, Call
from koopla_spec import fixtures
from support.hub import Reply, new_key_pair

if TYPE_CHECKING:
    from collections.abc import Callable

    from koopla import Koopla
    from support.hub import FakeHub


STRICT = manifest(
    actions={
        "create_invoice": {
            "input": {
                "type": "object",
                "required": ["amount"],
                "properties": {"amount": {"type": "number", "exclusiveMinimum": 0}},
            },
            "output": {
                "type": "object",
                "required": ["id"],
                "properties": {"id": {"type": "string"}},
            },
        }
    }
)


def echo_app(
    make_app: Callable[..., Koopla],
    doc: dict[str, object] | None = None,
    **options: Any,
) -> Koopla:
    app = make_app(doc, **options)

    @app.action("create_invoice")
    def create(params: dict[str, Any]) -> object:
        return params

    return app


def serve(app: Koopla, hub: FakeHub, body: bytes, **sign: Any) -> Any:
    answer = app.serve(body, hub.signed(app.name, body, **sign))
    assert answer.headers["content-type"] in {"application/json", "application/problem+json"}
    return answer


class TestSteps:
    def test_503_when_the_app_cant_connect(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        hub.answers["manifests"] = Reply(401, {"code": "unauthenticated", "detail": "no"})
        app = echo_app(make_app)
        answer = serve(app, hub, rpc())
        assert answer.status == 503
        assert body_of(answer) == {
            "type": "https://koopla.dev/docs/errors/not-connected",
            "title": "not_connected",
            "status": 503,
            "detail": "The app isn't connected to its hub yet.",
            "code": "not_connected",
        }

    def test_413_over_one_mib(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = echo_app(make_app)
        body = rpc(params={"pad": "x" * (1024 * 1024)})
        answer = serve(app, hub, body)
        assert (answer.status, body_of(answer)["code"]) == (413, "too_large")

    def test_one_mib_exactly_passes_the_size_step(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        app = echo_app(make_app)
        body = rpc(params={"pad": ""})
        body = rpc(params={"pad": "x" * (1024 * 1024 - len(body))})
        assert len(body) == 1024 * 1024
        assert serve(app, hub, body).status != 413

    @pytest.mark.parametrize(
        ("change", "reason"),
        [
            ({"headers": {}}, "missing_header"),
            ({"timestamp": "soon"}, "invalid_timestamp"),
            ({"timestamp": -301}, "timestamp_too_old"),
            ({"timestamp": 301}, "timestamp_too_new"),
            ({"secret_key": "other"}, "no_matching_signature"),
        ],
    )
    def test_401_for_each_verify_code(
        self, hub: FakeHub, make_app: Callable[..., Koopla], change: dict[str, Any], reason: str
    ) -> None:
        # A fixed wall clock: the signature's timestamp is whole seconds, and
        # the real clock moving past a second boundary between signing and
        # verifying turned an offset of 301 into 300, which passes.
        wall = 1_700_000_000
        app = echo_app(make_app, timers=dataclasses.replace(FAST, wall=lambda: float(wall)))
        body = rpc()
        if "headers" in change:
            headers: dict[str, str] = {}
        elif change.get("timestamp") == "soon":
            headers = {**hub.signed(app.name, body), "webhook-timestamp": "soon"}
        elif "timestamp" in change:
            headers = hub.signed(app.name, body, timestamp=wall + change["timestamp"])
        else:
            headers = hub.signed(
                app.name, body, secret_key=new_key_pair().secret_key, timestamp=wall
            )
        answer = app.serve(body, headers)
        assert answer.status == 401
        problem = body_of(answer)
        assert (problem["code"], problem["reason"]) == ("signature_invalid", reason)

    def test_header_names_in_any_case(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = echo_app(make_app)
        body = rpc()
        headers = {k.upper(): v for k, v in hub.signed(app.name, body).items()}
        assert app.serve(body, headers).status == 200

    def test_keys_are_fetched_again_once_a_minute(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        now = [1000.0]
        stale = new_key_pair()
        hub.public_keys = [stale.public_key]
        app = make_app(timers=dataclasses.replace(FAST, clock=lambda: now[0]))

        @app.action("create_invoice")
        def create(params: object) -> None:
            return None

        assert serve(app, hub, rpc(), secret_key=stale.secret_key).status == 200
        hub.public_keys = [hub.keys.public_key]
        assert serve(app, hub, rpc(call_id="call_2")).status == 200
        assert len(hub.requests("call-keys")) == 2

        hub.public_keys = [stale.public_key]
        now[0] += 59
        assert serve(app, hub, rpc(call_id="call_3"), secret_key=stale.secret_key).status == 401
        assert len(hub.requests("call-keys")) == 2
        now[0] += 1
        assert serve(app, hub, rpc(call_id="call_4"), secret_key=stale.secret_key).status == 200
        assert len(hub.requests("call-keys")) == 3

    def test_parse_error(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        answer = serve(echo_app(make_app), hub, b"{not json")
        assert body_of(answer) == {
            "jsonrpc": "2.0",
            "id": None,
            "error": {"code": -32700, "message": "Parse error: the body isn't JSON."},
        }

    @pytest.mark.parametrize("constant", [b"NaN", b"Infinity", b"-Infinity"])
    def test_nan_and_infinity_arent_json(
        self, hub: FakeHub, make_app: Callable[..., Koopla], constant: bytes
    ) -> None:
        body = rpc(params={"amount": 1}).replace(b"1}", constant + b"}", 1)
        assert body_of(serve(echo_app(make_app), hub, body))["error"]["code"] == -32700

    def test_invalid_request_carries_its_problems(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        body = json.dumps(
            {"jsonrpc": "2.0", "id": "call_1", "method": "create_invoice", "params": {}}
        ).encode()
        error = body_of(serve(echo_app(make_app), hub, body, call_id="call_1"))["error"]
        assert error["code"] == -32600
        assert {
            "code": "schema",
            "at": "",
            "message": "must have required property 'meta'",
        } in error["data"]["problems"]

    def test_a_response_is_not_a_request(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        body = json.dumps({"jsonrpc": "2.0", "id": "call_1", "result": {}}).encode()
        assert body_of(serve(echo_app(make_app), hub, body))["error"]["code"] == -32600

    def test_method_not_found(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        error = body_of(serve(echo_app(make_app), hub, rpc("void_invoice")))["error"]
        assert error == {
            "code": -32601,
            "message": "Method not found: invoicer has no action void_invoice.",
        }

    def test_input_refused_by_the_contract(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:
        error = body_of(serve(echo_app(make_app, STRICT), hub, rpc(params={"amount": 0})))["error"]
        assert error["code"] == -32602
        assert error["data"]["problems"] == [
            {"code": "schema", "at": "/amount", "message": "must be > 0"}
        ]

    def test_input_refused_by_the_code_warns(
        self, hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        app = make_app(STRICT)

        @app.action("create_invoice")
        def create(params: dict[str, int]) -> dict[str, str]:
            return {"id": "inv_1"}

        error = body_of(serve(app, hub, rpc(params={"amount": 1.5})))["error"]
        assert error["code"] == -32602
        assert error["data"]["problems"][0]["at"] == "/amount"
        warnings = [r for r in koopla_records(logs) if r.levelno == logging.WARNING]
        assert [r.getMessage() for r in warnings] == [
            "The code's type for create_invoice refused an input that koopla.json's contract accepts"
        ]
        assert "1.5" not in logs.text

    def test_replayed_attempt(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        ran: list[int] = []
        app = make_app()

        @app.action("create_invoice")
        def create(params: object, call: Call) -> None:
            ran.append(call.attempt)

        assert serve(app, hub, rpc()).status == 200
        answer = serve(app, hub, rpc())
        assert answer.status == 409
        assert body_of(answer)["detail"] == "Attempt 1 of the call call_8f2k1 has already run."
        assert serve(app, hub, rpc(attempt=2)).status == 200
        assert ran == [1, 2]

    def test_the_handler_gets_the_call(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        calls: list[Call] = []
        app = make_app()

        @app.action("create_invoice")
        def create(params: object, call: Call) -> None:
            calls.append(call)

        serve(app, hub, rpc(attempt=2, rule="invoice-on-order", event="evt_1"))
        assert calls == [Call("call_8f2k1", 2, "invoice-on-order", "evt_1")]

    def test_none_is_null(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = make_app()

        @app.action("create_invoice")
        def create(params: object) -> None:
            return None

        assert body_of(serve(app, hub, rpc())) == {
            "jsonrpc": "2.0",
            "id": "call_8f2k1",
            "result": None,
        }

    @pytest.mark.parametrize(
        ("error", "sent"),
        [
            (ActionError(-32602, "Bad amount"), {"code": -32602, "message": "Bad amount"}),
            (
                ActionError(4001, "Out of stock", {"sku": "a"}),
                {"code": 4001, "message": "Out of stock", "data": {"sku": "a"}},
            ),
            (ActionError(-1, "Nope", None), {"code": -1, "message": "Nope"}),
        ],
    )
    def test_action_error(
        self,
        hub: FakeHub,
        make_app: Callable[..., Koopla],
        error: ActionError,
        sent: dict[str, object],
    ) -> None:
        app = make_app()

        @app.action("create_invoice")
        def create(params: object) -> None:
            raise error

        assert body_of(serve(app, hub, rpc()))["error"] == sent

    @pytest.mark.parametrize("code", [-32000, -32099, -32768, 1.5, True])
    def test_action_error_refuses_reserved_codes(self, code: Any) -> None:
        with pytest.raises(ValueError, match="JSON-RPC code"):
            ActionError(code, "x")

    def test_an_exception_text_is_never_sent(
        self, hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        app = make_app()

        @app.action("create_invoice")
        def create(params: object) -> None:
            msg = "db password hunter2"
            raise RuntimeError(msg)

        answer = serve(app, hub, rpc())
        assert body_of(answer)["error"] == {"code": -32603, "message": "Internal error."}
        assert b"hunter2" not in answer.body
        assert [r.getMessage() for r in koopla_records(logs) if r.levelno == logging.ERROR] == [
            "The action create_invoice failed"
        ]

    def test_an_output_that_isnt_json(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = make_app()

        @app.action("create_invoice")
        def create(params: object) -> object:
            return {"total": math.nan}

        assert body_of(serve(app, hub, rpc()))["error"]["code"] == -32603

    def test_an_invalid_output_is_sent_with_one_warning(
        self, hub: FakeHub, make_app: Callable[..., Koopla], logs: pytest.LogCaptureFixture
    ) -> None:
        app = make_app(STRICT)

        @app.action("create_invoice")
        def create(params: object) -> dict[str, object]:
            return {"secret": "s3cr3t"}

        answer = serve(app, hub, rpc(params={"amount": 1}))
        assert body_of(answer)["result"] == {"secret": "s3cr3t"}
        warnings = [r for r in koopla_records(logs) if r.levelno == logging.WARNING]
        assert len(warnings) == 1, [(r.getMessage(), r.threadName) for r in koopla_records(logs)]
        assert "output_invalid" in warnings[0].getMessage()
        assert "s3cr3t" not in logs.text

    def test_an_output_over_one_mib(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = make_app()

        @app.action("create_invoice")
        def create(params: object) -> str:
            return "x" * (1024 * 1024)

        assert body_of(serve(app, hub, rpc()))["error"]["code"] == -32603

    def test_an_async_handler_from_sync_serve(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:

        threads: list[str] = []
        app = make_app()

        @app.action("create_invoice")
        async def create(params: object) -> str:
            threads.append(threading.current_thread().name)
            return "ok"

        assert body_of(serve(app, hub, rpc()))["result"] == "ok"
        assert threads == ["koopla-io"]


class TestAserve:
    @pytest.mark.anyio
    async def test_async_handler_in_the_request_task(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:

        loops: list[asyncio.AbstractEventLoop] = []
        app = make_app()

        @app.action("create_invoice")
        async def create(params: dict[str, Any]) -> dict[str, Any]:
            loops.append(asyncio.get_running_loop())
            return params

        body = rpc(params={"a": 1})
        answer = await app.aserve(body, hub.signed(app.name, body))
        assert body_of(answer)["result"] == {"a": 1}
        assert loops == [asyncio.get_running_loop()]

    @pytest.mark.anyio
    async def test_sync_handler_in_a_thread(
        self, hub: FakeHub, make_app: Callable[..., Koopla]
    ) -> None:

        threads: list[threading.Thread] = []
        app = make_app()

        @app.action("create_invoice")
        def create(params: object) -> str:
            threads.append(threading.current_thread())
            return "ok"

        body = rpc()
        answer = await app.aserve(body, hub.signed(app.name, body))
        assert body_of(answer)["result"] == "ok"
        assert threads[0] is not threading.current_thread()
        assert threads[0].name != "koopla-io"

    @pytest.mark.anyio
    async def test_each_refusal(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        app = echo_app(make_app)
        assert (await app.aserve(rpc(), {})).status == 401
        big = rpc(params={"pad": "x" * (1024 * 1024)})
        assert (await app.aserve(big, hub.signed(app.name, big))).status == 413
        body = rpc()
        assert (await app.aserve(body, hub.signed(app.name, body))).status == 200
        assert (await app.aserve(body, hub.signed(app.name, body))).status == 409

    @pytest.mark.anyio
    async def test_503(self, hub: FakeHub, make_app: Callable[..., Koopla]) -> None:
        hub.answers["call-keys"] = Reply(
            502, raw="<html>Bad gateway</html>", content_type="text/html"
        )
        app = echo_app(make_app)
        assert (await app.aserve(rpc(), {})).status == 503


def _valid_responses() -> list[tuple[str, dict[str, Any]]]:
    folder = fixtures() / "calls" / "valid"
    out = []
    for entry in sorted(folder.iterdir(), key=lambda e: e.name):
        doc = json.loads(entry.read_text(encoding="utf-8"))
        if "method" not in doc and isinstance(doc.get("id"), str):
            out.append((entry.name, doc))
    return out


@pytest.mark.parametrize(
    ("name", "response"), _valid_responses(), ids=lambda v: v if isinstance(v, str) else ""
)
def test_serve_writes_each_valid_response_fixture(
    hub: FakeHub, make_app: Callable[..., Koopla], name: str, response: dict[str, Any]
) -> None:
    """The SDK writes responses and never reads them, so it rebuilds each one (ADR-0033 §14)."""
    app = make_app()

    @app.action("create_invoice")
    def create(params: object) -> object:
        if "error" in response:
            error = response["error"]
            raise ActionError(error["code"], error["message"], error.get("data"))
        return response["result"]

    answer = serve(app, hub, rpc(call_id=response["id"]), call_id=response["id"])
    assert body_of(answer) == response, name
