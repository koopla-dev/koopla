"""Runs an implementation against the shared fixtures (ADR-0004 §4, ADR-0033 §10).

It is test support: only tests import it.

    @pytest.mark.parametrize("case", conformance_cases(subject), ids=lambda c: c.name)
    def test_conformance(case: ConformanceCase) -> None:
        case.check()

Each case is named after its fixture's path under spec/fixtures, as in Go
and TypeScript. The compat/, mappings/ and mcp/ cases check only what the
subject can: that its manifest and rule checks accept what they hold.
Comparing manifests, checking maps and translating tools stay Go's, and Go's
and TypeScript's runners check those fixtures' finer form.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final, NoReturn

from koopla_spec import callsig, fixtures
from koopla_spec._pointer import MISSING, resolve
from koopla_spec.validate import (
    Code,
    InvalidError,
    Problem,
    check_call,
    check_event,
    check_manifest,
    check_rule,
)

if TYPE_CHECKING:
    from importlib.resources.abc import Traversable

__all__ = [
    "ConformanceCase",
    "ConformanceError",
    "SignInput",
    "SignedRequest",
    "Subject",
    "call_sig",
    "checker",
    "conformance_cases",
]


@dataclass(frozen=True)
class SignedRequest:
    """A signed call as an app receives it, with the app's clock (README §7)."""

    public_keys: Sequence[str]
    endpoint: str
    headers: Mapping[str, str]
    """By name in the case the fixture writes it."""
    body: str
    now: int


@dataclass(frozen=True)
class SignInput:
    """What a signature fixture's call was signed with."""

    secret_key: str
    endpoint: str
    id: str
    timestamp: int
    body: str


Check = Callable[[object], Sequence[Problem]]


@dataclass(frozen=True)
class Subject:
    """The code under test. Leave a member out for a kind it doesn't handle.

    The checks return the problems they find: none to accept their input.
    """

    manifest: Check | None = None
    """Checks a parsed manifest."""
    call: Check | None = None
    """Checks one parsed JSON-RPC message of an action call."""
    payload: Callable[[object, str, object], Sequence[Problem]] | None = None
    """Checks (manifest, schema pointer, value): a value against an input, output or payload."""
    event: Check | None = None
    """Checks the parsed message an app sends to publish an event."""
    rule: Check | None = None
    """Checks a parsed rule. The mapping cases then check that each is well formed."""
    sign: Callable[[SignInput], str] | None = None
    """Signs a call and returns its webhook-signature."""
    verify: Callable[[SignedRequest], callsig.VerifyResult] | None = None
    """Verifies a signed call."""


@dataclass(frozen=True)
class ConformanceCase:
    """One fixture, named after its path under spec/fixtures."""

    name: str
    check: Callable[[], None] = field(repr=False)


class ConformanceError(AssertionError):
    """A subject that fails a fixture, or a fixture that breaks ADR-0004."""


def _checker_manifest(doc: object) -> Sequence[Problem]:
    try:
        check_manifest(doc)
    except InvalidError as err:
        return err.problems
    return ()


def _checker_payload(manifest: object, schema: str, value: object) -> Sequence[Problem]:
    try:
        checked = check_manifest(manifest)
    except InvalidError as err:
        _fail(f"the payload's manifest is invalid:\n{_describe(err.problems)}")
    return checked.check(schema, value)


checker: Final = Subject(
    manifest=_checker_manifest,
    call=check_call,
    event=check_event,
    rule=check_rule,
    payload=_checker_payload,
)
"""The subject backed by koopla_spec.validate."""

call_sig: Final = Subject(
    sign=lambda i: callsig.sign(
        secret_key=i.secret_key,
        endpoint=i.endpoint,
        call_id=i.id,
        timestamp=i.timestamp,
        body=i.body,
    )[callsig.HEADER_SIGNATURE],
    verify=lambda r: callsig.verify(
        public_keys=r.public_keys, endpoint=r.endpoint, headers=r.headers, body=r.body, now=r.now
    ),
)
"""The subject backed by koopla_spec.callsig."""


# The fixture tree: every folder and the folders inside it (ADR-0004 §3). A
# folder without any holds its cases itself.
_LAYOUT: Final[Mapping[str, Sequence[str]]] = {
    "calls": ("valid", "invalid"),
    "compat": ("breaking", "safe"),
    "manifests": ("valid", "invalid"),
    "payloads": ("valid", "invalid"),
    "events": ("valid", "invalid"),
    "rules": ("valid", "invalid"),
    "mappings": ("valid", "invalid"),
    "signatures": ("valid", "invalid"),
    "mcp": (),
}

_MANIFEST_CODES: Final = (
    Code.SCHEMA,
    Code.UNRESOLVED_REF,
    Code.INPUT_NOT_OBJECT,
    Code.PATTERN_NOT_PORTABLE,
)
_MAPPING_CODES: Final = (
    Code.APP_NOT_FOUND,
    Code.EVENT_NOT_FOUND,
    Code.ACTION_NOT_FOUND,
    Code.MAPPING_SYNTAX,
    Code.FIELD_NOT_FOUND,
    Code.FIELD_REQUIRED,
    Code.SOURCE_NOT_FOUND,
    Code.TYPE_MISMATCH,
    Code.VALUE_MISSING,
    Code.MAPPING_ERROR,
)
_PAYLOAD_SCHEMA: Final = re.compile(r"/(actions/[^/]+/(input|output)|events/[^/]+/payload)")
_MCP_MANIFEST: Final = {
    "koopla": "0.1",
    "app": "mcp-fixture",
    "version": "1.0.0",
    "transport": {"kind": "mcp"},
}


def conformance_cases(subject: Subject) -> list[ConformanceCase]:  # noqa: C901 - one branch per kind, as in TypeScript
    """Returns one case per fixture of the kinds the subject handles.

    Raises:
        ConformanceError: if the subject handles no kind, or the fixture tree
            breaks the layout of ADR-0004 §3.
    """
    if all(
        getattr(subject, kind) is None
        for kind in ("manifest", "call", "payload", "event", "rule", "sign", "verify")
    ):
        _fail("the subject handles no kind of fixture")
    files = _list_fixtures()
    cases: list[ConformanceCase] = []

    def add(folder: str, check: Callable[[object], None]) -> None:
        cases.extend(ConformanceCase(name, _bind(check, name)) for name in files[folder])

    manifest = subject.manifest
    if manifest is not None:
        add("manifests/valid", lambda doc: _accepts(manifest(doc)))
        add("manifests/invalid", lambda raw: _invalid_document(raw, manifest, _MANIFEST_CODES))
        for label in ("breaking", "safe"):
            add(f"compat/{label}", lambda raw: _compat(raw, manifest))
        add("mcp", lambda raw: _mcp(raw, manifest))
    call = subject.call
    if call is not None:
        add("calls/valid", lambda doc: _accepts(call(doc)))
        add("calls/invalid", lambda raw: _invalid_document(raw, call, (Code.SCHEMA,)))
    payload = subject.payload
    if payload is not None:
        add("payloads/valid", lambda raw: _valid_payload(raw, payload, manifest))
        add("payloads/invalid", lambda raw: _invalid_payload(raw, payload, manifest))
    event = subject.event
    if event is not None:
        add("events/valid", lambda doc: _accepts(event(doc)))
        add("events/invalid", lambda raw: _invalid_document(raw, event, (Code.SCHEMA,)))
    rule = subject.rule
    if rule is not None:
        add("rules/valid", lambda doc: _accepts(rule(doc)))
        add("rules/invalid", lambda raw: _invalid_document(raw, rule, (Code.SCHEMA,)))
        add(
            "mappings/valid",
            lambda raw: _mapping(_fields(raw, "description", "manifests", "rule"), rule, manifest),
        )
        add("mappings/invalid", lambda raw: _invalid_mapping(raw, rule, manifest))
    if subject.sign is not None or subject.verify is not None:
        add("signatures/valid", lambda raw: _valid_signature(raw, subject))
    verifier = subject.verify
    if verifier is not None:
        add("signatures/invalid", lambda raw: _invalid_signature(raw, verifier))
    return cases


def _bind(check: Callable[[object], None], name: str) -> Callable[[], None]:
    return lambda: check(_read_fixture(name))


def _list_fixtures() -> dict[str, list[str]]:
    """The *.json files of every folder in the layout, as paths under the root."""
    root = fixtures()
    errors: list[str] = []

    def entries(path: str) -> list[Traversable]:
        folder = _at_path(root, path)
        if not folder.is_dir():
            errors.append(f"{path}: missing")
            return []
        return sorted(folder.iterdir(), key=lambda e: e.name)

    errors.extend(
        f"{entry.name}: not part of the fixture layout"
        for entry in entries(".")
        if not (entry.name in _LAYOUT and entry.is_dir()) and entry.name != "README.md"
    )
    files: dict[str, list[str]] = {}
    for kind, subs in _LAYOUT.items():
        errors.extend(
            f"{kind}/{entry.name}: not part of the fixture layout"
            for entry in (entries(kind) if subs else [])
            if entry.name not in subs or not entry.is_dir()
        )
        for folder in [f"{kind}/{sub}" for sub in subs] or [kind]:
            listed = entries(folder)
            found = [
                f"{folder}/{e.name}" for e in listed if e.name.endswith(".json") and not e.is_dir()
            ]
            errors.extend(
                f"{folder}/{e.name}: only *.json files belong here"
                for e in listed
                if f"{folder}/{e.name}" not in found
            )
            if not found:
                errors.append(f"{folder}: has no fixtures")
            files[folder] = found
    if errors:
        _fail("spec/fixtures breaks the layout of ADR-0004 §3:\n" + "\n".join(errors))
    return files


def _at_path(root: Traversable, path: str) -> Traversable:
    node = root
    for part in path.split("/"):
        if part != ".":
            node = node / part
    return node


def _read_fixture(name: str) -> object:
    return json.loads(_at_path(fixtures(), name).read_text(encoding="utf-8"))


def _fields(raw: object, *want: str) -> dict[str, object]:
    """Checks that a case file has exactly the given members."""
    if not isinstance(raw, dict):
        _fixture("a case file is a JSON object")
    for name in raw:
        if name not in want:
            _fixture(f'unknown field "{name}": a case has {", ".join(want)}')
    for name in want:
        if name not in raw:
            _fixture(f'missing field "{name}"')
    if not isinstance(raw["description"], str) or raw["description"] == "":
        _fixture('"description" must be a non-empty string')
    return raw


@dataclass(frozen=True)
class _Expected:
    code: str
    at: str


def _expected_error(raw: object, document: object, codes: Sequence[Code]) -> _Expected:
    if (
        not isinstance(raw, dict)
        or len(raw) != 2  # noqa: PLR2004 - exactly code and at
        or not isinstance(raw.get("code"), str)
        or not isinstance(raw.get("at"), str)
    ):
        _fixture('"error" has exactly "code" and "at", both strings')
    want = _Expected(str(raw["code"]), str(raw["at"]))
    if want.code not in codes:
        _fixture(f'error code "{want.code}" is not one of {", ".join(codes)} here')
    if resolve(document, want.at) is MISSING:
        _fixture(f'error.at "{want.at}" names nothing in the document')
    return want


def _invalid_document(raw: object, check: Check, codes: Sequence[Code]) -> None:
    c = _fields(raw, "description", "error", "document")
    want = _expected_error(c["error"], c["document"], codes)
    _refuses(check(c["document"]), want)


def _payload_target(c: Mapping[str, object], manifest: Check | None) -> tuple[object, str]:
    name, schema = c["manifest"], c["schema"]
    if not isinstance(name, str) or not name.startswith("manifests/valid/"):
        _fixture('"manifest" must be the path of a fixture in manifests/valid/')
    if not isinstance(schema, str) or _PAYLOAD_SCHEMA.fullmatch(schema) is None:
        _fixture("\"schema\" must point at an action's input or output or an event's payload")
    doc = _read_fixture(name)
    if resolve(doc, schema) is MISSING:
        _fixture(f"{name} has no schema at {schema}")
    if manifest is not None:
        problems = manifest(doc)
        if problems:
            _fail(f"the subject refuses the case's manifest {name}:\n{_describe(problems)}")
    return doc, schema


def _valid_payload(
    raw: object, payload: Callable[[object, str, object], Sequence[Problem]], manifest: Check | None
) -> None:
    c = _fields(raw, "description", "manifest", "schema", "value")
    doc, schema = _payload_target(c, manifest)
    _accepts(payload(doc, schema, c["value"]))


def _invalid_payload(
    raw: object, payload: Callable[[object, str, object], Sequence[Problem]], manifest: Check | None
) -> None:
    c = _fields(raw, "description", "manifest", "schema", "value", "error")
    want = _expected_error(c["error"], c["value"], (Code.SCHEMA,))
    doc, schema = _payload_target(c, manifest)
    _refuses(payload(doc, schema, c["value"]), want)


def _compat(raw: object, manifest: Check) -> None:
    c = _fields(raw, "description", "rules", "findings", "before", "after")
    for side in ("before", "after"):
        problems = manifest(c[side])
        if problems:
            _fail(f'the subject refuses "{side}":\n{_describe(problems)}')


def _mcp(raw: object, manifest: Check) -> None:
    c = _fields(raw, "description", "tools", "actions", "schemas", "skipped", "relaxed")
    if not isinstance(c["actions"], dict) or not isinstance(c["schemas"], dict):
        _fixture('"actions" and "schemas" must be objects')
    problems = manifest({**_MCP_MANIFEST, "actions": c["actions"], "schemas": c["schemas"]})
    if problems:
        _fail(f"the subject refuses the case's actions and schemas:\n{_describe(problems)}")


def _mapping(c: Mapping[str, object], rule: Check, manifest: Check | None) -> None:
    problems = rule(c["rule"])
    if problems:
        _fixture(f"the case's rule is invalid:\n{_describe(problems)}")
    names = c["manifests"]
    if (
        not isinstance(names, list)
        or not names
        or not all(isinstance(n, str) and n.startswith("manifests/valid/") for n in names)
    ):
        _fixture(
            f'"manifests" must list paths of fixtures in manifests/valid/, got {json.dumps(names)}'
        )
    for name in names:
        doc = _read_fixture(name)
        refused = manifest(doc) if manifest is not None else ()
        if refused:
            _fail(f"the subject refuses the case's manifest {name}:\n{_describe(refused)}")


def _invalid_mapping(raw: object, rule: Check, manifest: Check | None) -> None:
    c = _fields(raw, "description", "manifests", "rule", "error")
    _expected_error(c["error"], c["rule"], _MAPPING_CODES)
    _mapping(c, rule, manifest)


def _signed_request(raw: object, *more: str) -> tuple[dict[str, object], SignedRequest]:
    c = _fields(raw, "description", "publicKeys", "endpoint", "now", "headers", "body", *more)
    keys, endpoint, now, headers, body = (
        c[k] for k in ("publicKeys", "endpoint", "now", "headers", "body")
    )
    if (
        not isinstance(keys, list)
        or not keys
        or not all(isinstance(k, str) for k in keys)
        or not isinstance(endpoint, str)
        or endpoint == ""
        or not isinstance(now, int)
        or isinstance(now, bool)
        or not isinstance(headers, dict)
        or not all(isinstance(v, str) for v in headers.values())
        or not isinstance(body, str)
    ):
        _fixture(
            '"publicKeys" is a list of strings, "endpoint" a string, "now" an integer, '
            '"headers" an object of strings and "body" a string'
        )
    return c, SignedRequest(keys, endpoint, headers, body, now)


def _header(request: SignedRequest, name: str) -> str:
    return next((v for k, v in request.headers.items() if k.lower() == name), "")


def _valid_signature(raw: object, subject: Subject) -> None:
    c, request = _signed_request(raw, "secretKey")
    if subject.verify is not None:
        result = subject.verify(request)
        if isinstance(result, callsig.Refused):
            _fail(f"the subject refuses a valid fixture: {result.code}: {result.message}")
    if subject.sign is not None:
        secret_key = c["secretKey"]
        if not isinstance(secret_key, str):
            _fixture('"secretKey" must be a string')
        got = subject.sign(
            SignInput(
                secret_key=secret_key,
                endpoint=request.endpoint,
                id=_header(request, callsig.HEADER_ID),
                timestamp=int(_header(request, callsig.HEADER_TIMESTAMP)),
                body=request.body,
            )
        )
        sent = _header(request, callsig.HEADER_SIGNATURE).split(" ")
        if got not in sent:
            _fail(
                f'sign returns "{got}", which is not one of the fixture\'s signatures {json.dumps(sent)}'
            )


def _invalid_signature(
    raw: object, verify: Callable[[SignedRequest], callsig.VerifyResult]
) -> None:
    c, request = _signed_request(raw, "error")
    error = c["error"]
    codes = [str(code) for code in callsig.VerifyCode]
    if not isinstance(error, dict) or len(error) != 1 or error.get("code") not in codes:
        _fixture(f'"error" has exactly "code", one of {", ".join(codes)}')
    want = error["code"]
    result = verify(request)
    if isinstance(result, callsig.Verified):
        _fail(f"the subject accepts an invalid fixture; want {want}")
    if result.code != want:
        _fail(f"the subject refuses with {result.code}, want {want}: {result.message}")


def _accepts(problems: Sequence[Problem]) -> None:
    if problems:
        _fail(f"the subject refuses a valid fixture:\n{_describe(problems)}")


def _refuses(problems: Sequence[Problem], want: _Expected) -> None:
    """Fails unless a problem has the expected code and location. Others may come with it."""
    if not problems:
        _fail(f'the subject accepts an invalid fixture; want {want.code} at "{want.at}"')
    if not any(p.code == want.code and p.at == want.at for p in problems):
        _fail(
            f'no problem is {want.code} at "{want.at}"; the subject reports:\n{_describe(problems)}'
        )


def _describe(problems: Sequence[Problem]) -> str:
    return "\n".join(f'  {p.code} at "{p.at}": {p.message}' for p in problems)


def _fail(message: str) -> NoReturn:
    raise ConformanceError(message)


def _fixture(message: str) -> NoReturn:
    raise ConformanceError("fixture: " + message)
