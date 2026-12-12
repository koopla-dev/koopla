"""Checks the wheels make build-py installed in a fresh environment (ADR-0033 §11).

That environment's Python runs it, so it imports only what the wheels hold.
"""

import json
import sys

from koopla_spec import fixtures
from koopla_spec.validate import check_manifest

doc = json.loads((fixtures() / "manifests" / "valid" / "invoicer.json").read_text(encoding="utf-8"))
check_manifest(doc)
sys.stdout.write("koopla-spec: the wheel's checker accepts manifests/valid/invoicer.json\n")

import threading  # noqa: E402 - after koopla-spec's check, which needs nothing of koopla

from koopla import Koopla, __version__  # noqa: E402

app = Koopla(name="invoicer", manifest=doc, token="kpl_smoke")  # noqa: S106 - a made-up token for a hub it never reaches


@app.action("create_invoice")
def create_invoice(_params: dict[str, object]) -> dict[str, object]:
    return {"id": "inv_1", "status": "draft"}


app.close()
if [t.name for t in threading.enumerate()] != ["MainThread"]:
    sys.exit("koopla: declaring an app started a thread")
sys.stdout.write(
    f"koopla {__version__}: an app declares an action without a thread or the network\n"
)
