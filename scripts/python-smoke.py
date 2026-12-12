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
