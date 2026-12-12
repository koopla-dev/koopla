"""Call signatures: the fixtures, the official library, and the errors (ADR-0009 §8)."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from koopla_spec.callsig import (
    HEADER_SIGNATURE,
    InvalidKeyError,
    InvalidMessageError,
    Refused,
    Verified,
    VerifyCode,
    sign,
    verify,
)
from standardwebhooks import webhooks
from standardwebhooks.webhooks import (
    WebhookAsymmetric,
    WebhookAsymmetricSigner,
    WebhookVerificationError,
)

FIXTURES = Path(__file__).parents[2] / "fixtures" / "signatures"
SECRET_KEY = "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="
PUBLIC_KEY = "whpk_ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ="
NOW = 1796570415
BODY = '{"jsonrpc":"2.0","id":"call_8f2k1","method":"create_invoice"}'


def cases(kind: str) -> list[Any]:
    return [
        pytest.param(json.loads(p.read_text(encoding="utf-8")), id=p.name)
        for p in sorted((FIXTURES / kind).glob("*.json"))
    ]


def header(c: dict[str, Any], name: str) -> str:
    return next((v for k, v in c["headers"].items() if k.lower() == name), "")


@pytest.fixture
def frozen_clock(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Sets the official library's clock to a fixture's now."""

    def at(now: int) -> None:
        class Frozen(datetime):
            @classmethod
            def now(cls, tz: Any = None) -> Any:
                return datetime.fromtimestamp(now, tz=tz or UTC)

        monkeypatch.setattr(webhooks, "datetime", Frozen)

    return at


def official_verifies(c: dict[str, Any]) -> bool:
    try:
        WebhookAsymmetric(c["endpoint"], c["publicKeys"]).verify(
            c["body"], c["headers"], json_parse=False
        )
    except (WebhookVerificationError, RuntimeError):
        return False
    return True


@pytest.mark.parametrize("c", cases("valid"))
def test_the_official_library_verifies_each_valid_fixture(
    c: dict[str, Any], frozen_clock: Any
) -> None:
    frozen_clock(c["now"])
    assert official_verifies(c)


@pytest.mark.parametrize("c", cases("invalid"))
def test_the_official_library_refuses_each_invalid_fixture(
    c: dict[str, Any], frozen_clock: Any
) -> None:
    frozen_clock(c["now"])
    assert not official_verifies(c)


@pytest.mark.parametrize("c", cases("valid"))
def test_sign_matches_the_official_library(c: dict[str, Any]) -> None:
    timestamp = int(header(c, "webhook-timestamp"))
    theirs = WebhookAsymmetricSigner(c["secretKey"]).sign(
        c["endpoint"], header(c, "webhook-id"), datetime.fromtimestamp(timestamp, tz=UTC), c["body"]
    )
    ours = sign(
        secret_key=c["secretKey"],
        endpoint=c["endpoint"],
        call_id=header(c, "webhook-id"),
        timestamp=timestamp,
        body=c["body"],
    )
    assert ours[HEADER_SIGNATURE] == theirs


def test_verifies_what_it_signs() -> None:
    headers = sign(
        secret_key=SECRET_KEY, endpoint="invoicer", call_id="call_1", timestamp=NOW, body=BODY
    )
    assert (
        verify(public_keys=[PUBLIC_KEY], endpoint="invoicer", headers=headers, body=BODY, now=NOW)
        == Verified()
    )
    assert (
        verify(
            public_keys=[PUBLIC_KEY],
            endpoint="invoicer",
            headers=headers,
            body=BODY.encode(),
            now=NOW,
        )
        == Verified()
    )


def test_another_endpoint_does_not_verify() -> None:
    headers = sign(
        secret_key=SECRET_KEY, endpoint="invoicer", call_id="call_1", timestamp=NOW, body=BODY
    )
    result = verify(public_keys=[PUBLIC_KEY], endpoint="shop", headers=headers, body=BODY, now=NOW)
    assert isinstance(result, Refused)
    assert result.code is VerifyCode.NO_MATCHING_SIGNATURE


@pytest.mark.parametrize(
    "key",
    [
        "",
        "whpk_",
        "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=",
        "whpk_AAAA",
        "whpk_not base64",
    ],
)
def test_refuses_a_bad_public_key(key: str) -> None:
    with pytest.raises(InvalidKeyError):
        verify(public_keys=[key], endpoint="invoicer", headers={}, body=BODY, now=NOW)


@pytest.mark.parametrize(("endpoint", "id_"), [("", "call_1"), ("a.b", "call_1"), ("invoicer", "")])
def test_refuses_a_message_it_cannot_sign(endpoint: str, id_: str) -> None:
    with pytest.raises(InvalidMessageError):
        sign(secret_key=SECRET_KEY, endpoint=endpoint, call_id=id_, timestamp=NOW, body=BODY)


def test_refuses_a_negative_timestamp() -> None:
    with pytest.raises(InvalidMessageError):
        sign(secret_key=SECRET_KEY, endpoint="invoicer", call_id="call_1", timestamp=-1, body=BODY)
