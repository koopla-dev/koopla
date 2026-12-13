# The scan, step by step (ADR-0033 §12): discover the app object, check the
# frameworks import, import the target, run the finders, build the schemas,
# and print one document. --discover stops after the first step, so the CLI
# can name the target in its spinner before the import starts.
from __future__ import annotations

import argparse
import importlib.util
import sys
from pathlib import Path

from koopla_scan._discover import discover
from koopla_scan._files import Root
from koopla_scan._finders import Candidate, find
from koopla_scan._load import check_installed, choose, load
from koopla_scan._protocol import Json, ScanError, emit
from koopla_scan._schemas import Request, build


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="koopla_scan")
    parser.add_argument("--root", default=".")
    parser.add_argument("--target")
    parser.add_argument("--framework", action="append", default=[])
    parser.add_argument("--discover", action="store_true")
    args = parser.parse_args(argv)
    out = sys.stdout
    # The app's own prints go to stderr, so stdout holds only the document.
    sys.stdout = sys.stderr
    try:
        result, body = _run(
            Path(args.root).resolve(), args.target, args.framework, discover_only=args.discover
        )
    except ScanError as error:
        result, body = "error", {"error": error.to_json()}
    finally:
        sys.stdout = out
    emit(out, result, body)
    return 0


def _run(
    path: Path, target: str | None, frameworks: list[str], *, discover_only: bool
) -> tuple[str, Json]:
    root = Root(path)
    discovery = discover(root)
    if discover_only:
        choose(discovery, None)
        return "discovered", {"files": discovery.files, "target": discovery.found[0].to_json()}
    check_installed(frameworks)
    loaded = load(root, discovery, target)
    finds = find(root, loaded)
    requests: list[Request] = []
    for kind, candidates in (("action", finds.actions), ("event", finds.events)):
        for index, candidate in enumerate(candidates):
            for place_name, place in candidate.places.items():
                requests.append(
                    Request(
                        place=place,
                        where={"kind": kind, "index": index, "place": place_name},
                        input_root=place_name == "input",
                    )
                )
    built = build(root, requests)
    schemas = iter(built.places)

    def entry(candidate: Candidate) -> Json:
        return {**candidate.to_json(), **{name: next(schemas) for name in candidate.places}}

    return "scanned", {
        "target": loaded.target,
        "framework": loaded.framework,
        "files": discovery.files,
        "koopla": importlib.util.find_spec("koopla") is not None,
        "actions": [entry(c) for c in finds.actions],
        "events": [entry(c) for c in finds.events],
        "schemas": built.schemas,
        "gaps": built.gaps,
    }
