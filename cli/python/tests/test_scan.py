# The scanner on small apps written for each case of ADR-0033 §14's
# koopla_scan row: each finder, discovery, --target, an import that raises,
# koopla missing, each normalisation row and each gap reason. Every
# document must fit scan.schema.json.
from __future__ import annotations

import json
import textwrap
from typing import TYPE_CHECKING, Any

import jsonschema
import pytest
from scanning import SCANNER, scan

if TYPE_CHECKING:
    from pathlib import Path

SCHEMA = json.loads((SCANNER / "scan.schema.json").read_text(encoding="utf-8"))


def write(root: Path, files: dict[str, str]) -> Path:
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(textwrap.dedent(text).lstrip(), encoding="utf-8")
    return root


def run(root: Path, *args: str, path: list[Path] | None = None) -> dict[str, Any]:
    document = scan(root, *args, path=path)
    jsonschema.validate(document, SCHEMA)
    return document


def error(document: dict[str, Any]) -> dict[str, Any]:
    assert document["result"] == "error", document
    found: dict[str, Any] = document["error"]
    return found


def fastapi_app(body: str = "", head: str = "") -> str:
    """An app with app = FastAPI() on line 5, head's imports before it, and body after."""
    lines = [
        "from typing import Any, Literal",
        "from fastapi import FastAPI",
        "from pydantic import BaseModel, Field",
        textwrap.dedent(head).strip(),
        "app = FastAPI()",
        textwrap.dedent(body).strip(),
    ]
    return "\n".join(lines) + "\n"


# Discovery.


def test_discovery_finds_one_app_object(tmp_path: Path) -> None:
    write(tmp_path, {"app/__init__.py": "", "app/main.py": fastapi_app()})
    document = run(tmp_path, "--discover")
    assert document["result"] == "discovered"
    assert document["target"] == {
        "target": "app.main:app",
        "factory": False,
        "framework": "fastapi",
        "file": "app/main.py",
        "line": 5,
    }


def test_discovery_reads_annotated_and_qualified_objects(tmp_path: Path) -> None:
    write(tmp_path, {"main.py": "import fastapi\n\napi: fastapi.FastAPI = fastapi.FastAPI()\n"})
    assert run(tmp_path, "--discover")["target"]["target"] == "main:api"


def test_discovery_finds_a_flask_factory(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "shop/__init__.py": """
            from flask import Flask

            def create_app():
                return Flask(__name__)
            """
        },
    )
    found = run(tmp_path, "--discover")["target"]
    assert (found["target"], found["factory"], found["framework"]) == (
        "shop:create_app",
        True,
        "flask",
    )
    assert run(tmp_path, "--framework", "flask")["target"] == "shop:create_app()"


def test_discovery_skips_tests_environments_and_hidden_folders(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(),
            "tests/test_main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
            "test_other.py": "from fastapi import FastAPI\napp = FastAPI()\n",
            "env/pyvenv.cfg": "",
            "env/lib/site.py": "from fastapi import FastAPI\napp = FastAPI()\n",
            ".cache/x.py": "from fastapi import FastAPI\napp = FastAPI()\n",
        },
    )
    document = run(tmp_path, "--discover")
    assert (document["files"], document["target"]["target"]) == (1, "main:app")


def test_discovery_with_none_is_not_found(tmp_path: Path) -> None:
    write(tmp_path, {"a.py": "x = 1\n", "b.py": "y = 2\n"})
    assert error(run(tmp_path, "--discover")) == {"reason": "not_found", "target": None, "files": 2}


def test_discovery_with_several_is_ambiguous_in_path_order(tmp_path: Path) -> None:
    write(
        tmp_path,
        {"z.py": "from flask import Flask\nweb = Flask(__name__)\n", "a.py": fastapi_app()},
    )
    found = error(run(tmp_path, "--discover"))
    assert found["reason"] == "ambiguous"
    assert [c["target"] for c in found["candidates"]] == ["a:app", "z:web"]


def test_a_src_layout_imports_from_src(tmp_path: Path) -> None:
    write(tmp_path, {"src/svc/__init__.py": "", "src/svc/main.py": fastapi_app()})
    assert run(tmp_path, "--discover")["target"]["target"] == "svc.main:app"
    assert run(tmp_path, "--framework", "fastapi")["result"] == "scanned"


# --target.


def test_target_picks_one_of_several(tmp_path: Path) -> None:
    write(tmp_path, {"a.py": fastapi_app(), "b.py": fastapi_app()})
    assert run(tmp_path, "--target", "b:app")["target"] == "b:app"


@pytest.mark.parametrize(
    ("target", "missing", "extra"),
    [
        ("mian:app", "module", {}),
        ("main:api", "attribute", {}),
        ("main:settings", "type", {"found": "dict"}),
    ],
)
def test_a_target_that_names_nothing_is_not_found(
    tmp_path: Path, target: str, missing: str, extra: dict[str, str]
) -> None:
    write(tmp_path, {"main.py": fastapi_app(body="settings = {}")})
    assert error(run(tmp_path, "--target", target)) == {
        "reason": "not_found",
        "target": target,
        "missing": missing,
        "files": 1,
        "discovered": "main:app",
        **extra,
    }


# The import.


def test_an_import_that_raises_names_the_innermost_frame_in_the_app(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "app/__init__.py": "",
            "app/settings.py": "import os\n\nTOKEN = os.environ['DATABASE_URL']\n",
            "app/main.py": fastapi_app(head="from app import settings"),
        },
    )
    assert error(run(tmp_path, "--framework", "fastapi")) == {
        "reason": "import_failed",
        "target": "app.main:app",
        "exception": {
            "type": "KeyError",
            "message": "'DATABASE_URL'",
            "file": "app/settings.py",
            "line": 3,
        },
    }


def test_a_module_the_app_lacks_is_named(tmp_path: Path) -> None:
    write(tmp_path, {"main.py": fastapi_app(head="import sqlalchemy_not_installed")})
    exception = error(run(tmp_path))["exception"]
    assert (exception["type"], exception["module"]) == (
        "ModuleNotFoundError",
        "sqlalchemy_not_installed",
    )


def test_a_framework_that_doesnt_import_stops_before_the_app_runs(tmp_path: Path) -> None:
    write(tmp_path, {"main.py": "raise SystemExit('ran')\n"})
    assert error(run(tmp_path, "--framework", "not_a_real_framework")) == {
        "reason": "packages_missing",
        "module": "not_a_real_framework",
    }


def test_koopla_missing_names_the_file_that_imports_it(tmp_path: Path) -> None:
    shadow = write(
        tmp_path / "shadow",
        {
            "koopla/__init__.py": "raise ModuleNotFoundError(\"No module named 'koopla'\", name='koopla')\n"
        },
    )
    app = write(tmp_path / "app", {"main.py": fastapi_app(), "hooks.py": "import koopla\n"})
    (app / "main.py").write_text(
        (app / "main.py").read_text(encoding="utf-8") + "import hooks\n", encoding="utf-8"
    )
    assert error(run(app, path=[shadow])) == {
        "reason": "koopla_missing",
        "module": "koopla",
        "file": "hooks.py",
    }


def test_the_apps_prints_never_reach_stdout(tmp_path: Path) -> None:
    write(tmp_path, {"main.py": fastapi_app(head="print('starting up')")})
    assert run(tmp_path)["result"] == "scanned"


# The finders.


def test_fastapi_routes_spread_one_model_body_and_skip_the_sdk_route(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(
                head="from koopla import Koopla\nfrom koopla.fastapi import router",
                body="""
                k = Koopla(name="shop")
                app.include_router(router(k))

                class Refund(BaseModel):
                    reason: str

                @app.api_route("/orders/{order_id}/refund", methods=["POST", "PUT"])
                def refund(order_id: int, refund: Refund, dry_run: bool = False) -> None:
                    '''Refund an order.'''

                @app.post("/stripe/webhook")
                def stripe() -> None: ...
                """,
            )
        },
    )
    actions = run(tmp_path)["actions"]
    assert [(a["method"], a["path"]) for a in actions] == [
        ("POST", "/orders/{order_id}/refund"),
        ("PUT", "/orders/{order_id}/refund"),
    ]
    assert actions[0]["description"] == "Refund an order."
    assert actions[0]["input"] == {
        "type": "object",
        "properties": {
            "order_id": {"type": "integer"},
            "dry_run": {"type": "boolean", "default": False},
            "reason": {"type": "string"},
        },
        "required": ["order_id", "reason"],
    }
    assert actions[0]["output"] == {"type": "null"}


def test_flask_routes_type_path_parameters_by_converter(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "web.py": """
            from flask import Flask
            app = Flask(__name__)

            @app.get("/files/<uuid:file_id>/<path:rest>/<float:size>/<int:n>")
            def read(file_id, rest, size, n):
                return ""
            """
        },
    )
    action = run(tmp_path)["actions"][0]
    assert action["input"]["properties"] == {
        "file_id": {"type": "string", "format": "uuid"},
        "rest": {"type": "string"},
        "size": {"type": "number"},
        "n": {"type": "integer"},
    }
    assert action["output"] == {}


def test_the_sdk_finder_reads_actions_and_events_with_their_lines(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(
                head="from koopla import Call, Koopla",
                body="""
                k = Koopla(name="shop")

                class Paid(BaseModel):
                    order: str

                @k.action("pay_order")
                def pay(input: Paid, call: Call) -> Paid:
                    return input

                paid = k.event("order.paid", Paid)
                """,
            )
        },
    )
    document = run(tmp_path)
    assert [(a["name"], a["line"]) for a in document["actions"]] == [("pay_order", 11)]
    assert [(e["name"], e["line"], e["payload"]) for e in document["events"]] == [
        ("order.paid", 15, {"$ref": "#/schemas/Paid"})
    ]


def test_two_koopla_apps_are_an_error(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(
                head="from koopla import Koopla", body='a = Koopla(name="a")\nb = Koopla(name="b")'
            )
        },
    )
    found = error(run(tmp_path))
    assert found["reason"] == "several_sdk_apps"
    assert [a["line"] for a in found["apps"]] == [6, 6]


# Normalisation (ADR-0033 §12's table).


def test_titles_are_left_out_unless_the_code_sets_one(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(
                body="""
                class Order(BaseModel):
                    '''An order.'''
                    order_id: str = Field(title="Order number", description="As printed")
                    status: Literal["open"]
                    note: str | None = None
                    kind: Literal["a", "b"] = "a"

                @app.get("/o")
                def get() -> Order: ...
                """
            )
        },
    )
    assert run(tmp_path)["schemas"]["Order"] == {
        "type": "object",
        "description": "An order.",
        "properties": {
            "order_id": {"type": "string", "title": "Order number", "description": "As printed"},
            "status": {"const": "open"},
            "note": {"anyOf": [{"type": "string"}, {"type": "null"}], "default": None},
            "kind": {"enum": ["a", "b"], "type": "string", "default": "a"},
        },
        "required": ["order_id", "status"],
    }


def test_a_discriminator_is_left_out_and_the_union_stays(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(
                body="""
                class Card(BaseModel):
                    kind: Literal["card"]

                class Bank(BaseModel):
                    kind: Literal["bank"]

                class Payment(BaseModel):
                    method: Card | Bank = Field(discriminator="kind")

                @app.post("/p")
                def pay(payment: Payment) -> None: ...
                """
            )
        },
    )
    method = run(tmp_path)["actions"][0]["input"]["properties"]["method"]
    assert method == {"oneOf": [{"$ref": "#/schemas/Card"}, {"$ref": "#/schemas/Bank"}]}


def test_a_library_type_is_inlined(tmp_path: Path) -> None:
    lib = write(
        tmp_path / "lib",
        {
            "money/__init__.py": "from pydantic import BaseModel\nclass Money(BaseModel):\n    cents: int\n"
        },
    )
    app = write(
        tmp_path / "app",
        {
            "main.py": fastapi_app(
                head="from money import Money", body='@app.get("/m")\ndef m() -> Money: ...'
            )
        },
    )
    document = run(app, path=[lib])
    assert document["actions"][0]["output"] == {
        "type": "object",
        "properties": {"cents": {"type": "integer"}},
        "required": ["cents"],
    }
    assert document["schemas"] == {}


def test_two_types_that_share_a_name_are_both_inlined(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "a.py": "from pydantic import BaseModel\nclass Item(BaseModel):\n    a: int\n",
            "b.py": "from pydantic import BaseModel\nclass Item(BaseModel):\n    b: int\n",
            "main.py": fastapi_app(
                head="import a, b",
                body='@app.get("/x")\ndef x() -> a.Item: ...\n@app.get("/y")\ndef y() -> b.Item: ...',
            ),
        },
    )
    document = run(tmp_path, "--target", "main:app")
    assert document["schemas"] == {}
    assert document["actions"][1]["output"]["properties"] == {"b": {"type": "integer"}}


# Gaps.


def test_each_gap_reason(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(
                head="from collections.abc import Callable",
                body="""
                class Hook(BaseModel):
                    name: str
                    meta: dict[str, Any]
                    call: Callable[[], None]

                @app.get("/hooks/{name}")
                def get_hook(name: str, extra: Any = None) -> Hook: ...

                @app.delete("/hooks/{name}")
                def delete_hook(name: str):
                    ...
                """,
            )
        },
    )
    document = run(tmp_path)
    gaps = [
        (g["in"], g["at"], g["path"], g["reason"], g.get("type"), g["line"])
        for g in document["gaps"]
    ]
    assert gaps == [
        (
            {"kind": "action", "index": 0, "place": "input"},
            "/properties/extra",
            ".extra",
            "any",
            "Any",
            11,
        ),
        ({"kind": "action", "index": 1, "place": "output"}, "", "", "missing", None, 14),
        (
            {"kind": "schema", "name": "Hook"},
            "/properties/meta/additionalProperties",
            ".meta.*",
            "any",
            "Any",
            8,
        ),
        (
            {"kind": "schema", "name": "Hook"},
            "/properties/call",
            ".call",
            "unsupported",
            "Callable",
            9,
        ),
    ]
    assert document["schemas"]["Hook"]["properties"]["call"] == {}


def test_a_gap_at_an_inputs_root_is_an_object(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "main.py": fastapi_app(
                head="from koopla import Call, Koopla",
                body='k = Koopla(name="s")\n@k.action("do")\ndef do(input: Any, call: Call) -> None: ...',
            )
        },
    )
    document = run(tmp_path)
    assert document["actions"][0]["input"] == {"type": "object"}
    assert document["gaps"][0]["reason"] == "any"


def test_a_flask_body_is_a_gap(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "web.py": """
            from flask import Flask, request
            app = Flask(__name__)

            @app.post("/orders/<int:order_id>/refund")
            def refund(order_id: int) -> dict[str, int]:
                return {"amount": request.json["amount"]}
            """
        },
    )
    document = run(tmp_path)
    assert document["actions"][0]["input"] == {"type": "object"}
    assert document["gaps"][0] | {"in": None} == {
        "in": None,
        "at": "",
        "path": "",
        "reason": "missing",
        "body": True,
        "file": "web.py",
        "line": 4,
    }


def test_without_pydantic_a_flask_apps_bodies_and_outputs_are_gaps(tmp_path: Path) -> None:
    shadow = write(
        tmp_path / "shadow", {"pydantic/__init__.py": "raise ImportError('no pydantic')\n"}
    )
    app = write(
        tmp_path / "app",
        {
            "web.py": """
            from flask import Flask
            app = Flask(__name__)

            @app.get("/orders/<int:order_id>")
            def get(order_id: int) -> dict[str, int]:
                return {}
            """
        },
    )
    document = run(app, path=[shadow])
    action = document["actions"][0]
    assert action["input"]["properties"] == {"order_id": {"type": "integer"}}
    assert [(g["reason"], g.get("type")) for g in document["gaps"]] == [("unsupported", "dict")]
