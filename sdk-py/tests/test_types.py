"""Types in code: TypeAdapters, aliases, and problems (ADR-0033 §3)."""

from __future__ import annotations

import dataclasses
from typing import Annotated, Any, Literal

import pytest
from koopla import Call, DeclarationError, Koopla
from koopla._types import Parsed, code_type, dump, handler_signature, parse
from koopla_spec.validate import Code, Problem
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

# Pydantic takes typing.TypedDict from Python 3.12 only.
from typing_extensions import TypedDict


class Invoice(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    bill_to: str
    amount: Annotated[float, Field(gt=0)]


@dataclasses.dataclass
class Refund:
    order_id: str


class Order(TypedDict):
    id: str
    lines: list[int]


def test_a_model_by_alias() -> None:
    code = code_type(Invoice, "create_invoice", "input")
    parsed = parse(code, {"billTo": "ana@example.com", "amount": 10})
    assert parsed == Parsed(Invoice(bill_to="ana@example.com", amount=10))
    assert dump(code, Invoice(bill_to="a", amount=1)) == {"billTo": "a", "amount": 1.0}


def test_a_dataclass_and_a_typeddict() -> None:
    assert parse(code_type(Refund, "r", "input"), {"order_id": "o"}) == Parsed(Refund("o"))
    assert parse(code_type(Order, "o", "input"), {"id": "1", "lines": [1]}) == Parsed(
        {"id": "1", "lines": [1]}
    )
    assert parse(code_type(Literal["a", "b"], "l", "input"), "a") == Parsed("a")


def test_validation_errors_as_pointers() -> None:
    problems = parse(code_type(Order, "o", "input"), {"id": 1, "lines": [1, "x"]})
    assert problems == [
        Problem(Code.SCHEMA, "/id", "Input should be a valid string"),
        Problem(
            Code.SCHEMA,
            "/lines/1",
            "Input should be a valid integer, unable to parse string as an integer",
        ),
    ]


def test_pointer_tokens_are_escaped() -> None:
    problems = parse(code_type(dict[str, int], "o", "input"), {"a/b~c": "x"})
    assert isinstance(problems, list)
    assert problems[0].at == "/a~1b~0c"


def test_a_type_pydantic_cant_take() -> None:
    class Opaque:
        pass

    with pytest.raises(DeclarationError) as caught:
        code_type(Opaque, "create_invoice", "input")
    assert caught.value.declared == "create_invoice"
    assert "Pydantic" in str(caught.value)


def test_the_hint_or_the_argument() -> None:
    def handler(input: Invoice) -> Refund:  # noqa: A002 - the sample's name
        raise NotImplementedError

    signature = handler_signature(handler, "x", None)
    assert signature.input.type is Invoice
    assert signature.output is not None
    assert signature.output.type is Refund
    assert not signature.takes_call
    assert handler_signature(handler, "x", Invoice).input.type is Invoice
    with pytest.raises(DeclarationError, match=r"Refund in @app\.action and Invoice"):
        handler_signature(handler, "x", Refund)


def test_no_type() -> None:
    def handler(input):  # type: ignore[no-untyped-def]  # noqa: A002, ANN001, ANN202 - an untyped handler
        return input

    with pytest.raises(DeclarationError, match="has no type"):
        handler_signature(handler, "x", None)
    signature = handler_signature(handler, "x", Order)
    assert signature.output is None


def test_no_input() -> None:
    with pytest.raises(DeclarationError, match="takes no input"):
        handler_signature(lambda: None, "x", Order)


def test_takes_the_call_and_async() -> None:
    async def handler(input: Order, call: Call) -> None:  # noqa: A002 - the sample's name
        return None

    signature = handler_signature(handler, "x", None)
    assert signature.takes_call
    assert signature.is_async


def test_future_annotations_resolve() -> None:
    # This module uses from __future__ import annotations, so hints are strings.
    def handler(input: Invoice) -> Invoice:  # noqa: A002 - the sample's name
        return input

    assert handler_signature(handler, "x", None).input.type is Invoice


def test_decorator_returns_the_handler() -> None:
    app = Koopla(name="invoicer")

    def create(input: Invoice) -> dict[str, Any]:  # noqa: A002 - the sample's name
        return {}

    assert app.action("create_invoice")(create) is create
    action = app.actions["create_invoice"]
    assert (action.name, action.input, action.output, action.handler) == (
        "create_invoice",
        Invoice,
        dict[str, Any],
        create,
    )


def test_declarations() -> None:
    app = Koopla(name="invoicer")
    paid = app.event("invoice.paid", Invoice)
    assert (paid.name, paid.payload) == ("invoice.paid", Invoice)
    assert app.events == {"invoice.paid": paid}
    with pytest.raises(DeclarationError, match="declared twice"):
        app.event("invoice.paid", Invoice)
    with pytest.raises(TypeError):
        app.events["x"] = paid  # type: ignore[index]
