"""Signs the hub's calls to apps and verifies them (README §7, ADR-0009 §8).

Calls are signed with Standard Webhooks 1.0.0 asymmetric `v2a` signatures:
Ed25519 over the SHA-256 of `<endpoint id>.<webhook-id>.<webhook-timestamp>.<body>`.
The endpoint id is the app id, and `webhook-id` is the call id. The hub signs
in Go; `sign` is here for tests and fake hubs.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import re
import time
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING, Final, Literal

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

__all__ = [
    "HEADER_ID",
    "HEADER_SIGNATURE",
    "HEADER_TIMESTAMP",
    "TOLERANCE_SECONDS",
    "InvalidKeyError",
    "InvalidMessageError",
    "Refused",
    "Verified",
    "VerifyCode",
    "VerifyResult",
    "sign",
    "verify",
]

HEADER_ID: Final = "webhook-id"
"""The call's id, the same on every attempt."""
HEADER_TIMESTAMP: Final = "webhook-timestamp"
"""When the attempt was signed, in whole seconds since the Unix epoch."""
HEADER_SIGNATURE: Final = "webhook-signature"
"""One or more signatures, separated by spaces."""

TOLERANCE_SECONDS: Final = 300
"""How far a call's timestamp may be from the app's clock, in seconds."""


class VerifyCode(StrEnum):
    """Why a call failed verification. The list is closed (README §7)."""

    MISSING_HEADER = "missing_header"
    INVALID_TIMESTAMP = "invalid_timestamp"
    TIMESTAMP_TOO_OLD = "timestamp_too_old"
    TIMESTAMP_TOO_NEW = "timestamp_too_new"
    NO_MATCHING_SIGNATURE = "no_matching_signature"


@dataclass(frozen=True)
class Verified:
    """A call whose signature verifies."""

    ok: Literal[True] = True


@dataclass(frozen=True)
class Refused:
    """A call that failed verification. The app answers 401 and doesn't run it."""

    code: VerifyCode
    message: str
    """For people. It is never compared."""
    ok: Literal[False] = False


VerifyResult = Verified | Refused


class InvalidKeyError(ValueError):
    """A key whose text is not a Standard Webhooks Ed25519 key."""


class InvalidMessageError(ValueError):
    """An endpoint id or call id that can't be signed: empty, or an endpoint with a "."."""


def sign(
    *, secret_key: str, endpoint: str, call_id: str, timestamp: int, body: bytes | str
) -> dict[str, str]:
    """Signs one attempt of a call to an app and returns its three headers.

    Raises:
        InvalidKeyError: if the secret key can't be read.
        InvalidMessageError: if the endpoint id, call id or timestamp can't be signed.
    """
    _check_message(endpoint, call_id)
    if timestamp < 0:
        msg = f"the timestamp {timestamp} is not seconds since the Unix epoch"
        raise InvalidMessageError(msg)
    seed = _decode_key(secret_key, _SECRET_PREFIX)
    key = Ed25519PrivateKey.from_private_bytes(seed)
    signature = key.sign(_digest(endpoint, call_id, timestamp, body))
    return {
        HEADER_ID: call_id,
        HEADER_TIMESTAMP: str(timestamp),
        HEADER_SIGNATURE: _SIGNATURE_PREFIX + base64.b64encode(signature).decode("ascii"),
    }


def verify(  # noqa: C901 - README §7's steps, in order
    *,
    public_keys: Sequence[str],
    endpoint: str,
    headers: Mapping[str, str],
    body: bytes | str,
    now: float | None = None,
) -> VerifyResult:
    """Verifies a call an app received.

    It verifies when any `v2a` signature in the header verifies with any of
    the keys, and the timestamp is within 5 minutes of the app's clock.

    Args:
        public_keys: the hub's public keys, `whpk_…`, from `GET /api/v1/call-keys`.
        endpoint: the app's own id. Never take it from the request.
        headers: the request's headers, by name in any case.
        body: the body exactly as received, before any JSON parsing.
        now: the app's clock, in seconds since the Unix epoch. Defaults to now.

    Raises:
        InvalidKeyError: if a public key can't be read.
        InvalidMessageError: if the endpoint id can't be signed.
    """
    _check_message(endpoint, "-")
    keys = [
        Ed25519PublicKey.from_public_bytes(_decode_key(text, _PUBLIC_PREFIX))
        for text in public_keys
    ]
    lower = {name.lower(): value for name, value in headers.items()}
    id_ = lower.get(HEADER_ID, "")
    timestamp_text = lower.get(HEADER_TIMESTAMP, "")
    signatures = lower.get(HEADER_SIGNATURE, "")
    for name, value in (
        (HEADER_ID, id_),
        (HEADER_TIMESTAMP, timestamp_text),
        (HEADER_SIGNATURE, signatures),
    ):
        if value == "":
            return Refused(VerifyCode.MISSING_HEADER, f"the request has no {name}")

    if _TIMESTAMP.fullmatch(timestamp_text) is None:
        return Refused(
            VerifyCode.INVALID_TIMESTAMP,
            f'{HEADER_TIMESTAMP} "{timestamp_text}" is not whole seconds since the Unix epoch',
        )
    timestamp = int(timestamp_text)
    clock = int(time.time() if now is None else now)
    if clock - timestamp > TOLERANCE_SECONDS:
        return Refused(VerifyCode.TIMESTAMP_TOO_OLD, f"signed {clock - timestamp} seconds ago")
    if timestamp - clock > TOLERANCE_SECONDS:
        return Refused(VerifyCode.TIMESTAMP_TOO_NEW, f"signed {timestamp - clock} seconds from now")

    digest = _digest(endpoint, id_, timestamp, body)
    for versioned in signatures.split(" "):
        if not versioned.startswith(_SIGNATURE_PREFIX):
            continue
        signature = _decode_base64(versioned[len(_SIGNATURE_PREFIX) :])
        if signature is None or len(signature) != _SIGNATURE_BYTES:
            continue
        for key in keys:
            try:
                key.verify(signature, digest)
            except InvalidSignature:
                continue
            return Verified()
    return Refused(
        VerifyCode.NO_MATCHING_SIGNATURE, f"no v2a signature verifies with the {len(keys)} keys"
    )


_SECRET_PREFIX: Final = "whsk_"  # noqa: S105 - the prefix of every secret key, not a secret
_PUBLIC_PREFIX: Final = "whpk_"
_SIGNATURE_PREFIX: Final = "v2a,"
_KEY_BYTES: Final = 32
_SIGNATURE_BYTES: Final = 64
# Decimal digits, with no sign and no leading zero, small enough to be exact
# as a JavaScript number.
_TIMESTAMP: Final = re.compile(r"0|[1-9][0-9]{0,14}")
_BASE64: Final = re.compile(r"(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?")


def _check_message(endpoint: str, id_: str) -> None:
    if endpoint == "":
        msg = "the endpoint id is empty"
        raise InvalidMessageError(msg)
    if "." in endpoint:
        msg = f'the endpoint id "{endpoint}" has a "."'
        raise InvalidMessageError(msg)
    if id_ == "":
        msg = "the call id is empty"
        raise InvalidMessageError(msg)


def _digest(endpoint: str, id_: str, timestamp: int, body: bytes | str) -> bytes:
    """What v2a signs: the SHA-256 of `<endpoint>.<id>.<timestamp>.<body>`."""
    raw = body.encode() if isinstance(body, str) else body
    return hashlib.sha256(f"{endpoint}.{id_}.{timestamp}.".encode() + raw).digest()


def _decode_key(text: str, prefix: str) -> bytes:
    if not text.startswith(prefix):
        msg = f'the key doesn\'t start with "{prefix}"'
        raise InvalidKeyError(msg)
    raw = _decode_base64(text[len(prefix) :])
    if raw is None:
        msg = f'the key isn\'t "{prefix}" and base64'
        raise InvalidKeyError(msg)
    if len(raw) != _KEY_BYTES:
        msg = f"the key is {len(raw)} bytes, want {_KEY_BYTES}"
        raise InvalidKeyError(msg)
    return raw


def _decode_base64(text: str) -> bytes | None:
    """Decodes padded, canonical base64, or returns None."""
    if _BASE64.fullmatch(text) is None:
        return None
    try:
        raw = base64.b64decode(text, validate=True)
    except binascii.Error:
        return None
    return raw if base64.b64encode(raw).decode("ascii") == text else None
