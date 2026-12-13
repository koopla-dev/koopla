"""The hub's API as the SDK uses it, with httpx (ADR-0011 §4, §6, ADR-0033 §4, §8).

Publish the manifest, read the call keys, send heartbeats and publish events,
and where a websocket app opens its connection (ADR-0031 §2). The hub's
problems become typed errors by their code (ADR-0011 §7). It runs on the
SDK's I/O loop only.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Final, Literal, cast
from urllib.parse import quote, urlsplit, urlunsplit

import httpx
from koopla_spec.validate import Code, Problem

from koopla._errors import (
    ForbiddenError,
    HubError,
    HubUnreachableError,
    KooplaError,
    ManifestInvalidError,
    PayloadInvalidError,
    UnauthenticatedError,
    VersionConflictError,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

REQUEST_TIMEOUT_S: Final = 10.0
"""How long any request to the hub may take."""


@dataclass(frozen=True)
class EventReceipt:
    """The hub's answer to a published event (ADR-0010 §2)."""

    id: str
    """The id the hub gave the event."""
    received_at: datetime
    """When the hub received it."""


class HubClient:
    """One app's client for its hub. Make it, use it and close it on the I/O loop."""

    def __init__(self, hub: str, token: str, *, hub_from_default: bool) -> None:
        self.hub = hub
        self.token = token
        self._hub_from_default = hub_from_default
        self._client = httpx.AsyncClient(
            base_url=hub,
            headers={"authorization": f"Bearer {token}", "accept": "application/json"},
            timeout=REQUEST_TIMEOUT_S,
            follow_redirects=False,
        )
        self._in_flight = 0
        self._closing = False

    async def aclose(self) -> None:
        """Refuses new requests, and closes its connections once the requests in flight end."""
        self._closing = True
        if self._in_flight == 0:
            await self._client.aclose()

    async def publish_manifest(self, doc: Mapping[str, object]) -> None:
        """POST /api/v1/manifests. 200 and 201 both succeed."""
        await self._request("POST", "/api/v1/manifests", doc)

    async def call_keys(self) -> list[str]:
        """GET /api/v1/call-keys: the public keys the hub signs calls with."""
        body = await self._request("GET", "/api/v1/call-keys")
        keys = body.get("keys") if isinstance(body, dict) else None
        if not isinstance(keys, list) or not all(
            isinstance(k, dict) and isinstance(k.get("publicKey"), str) for k in keys
        ):
            raise self.unreachable(200, "its call keys aren't the expected JSON")
        return [cast("str", k["publicKey"]) for k in keys]

    async def heartbeat(self, app: str) -> None:
        """POST /api/v1/apps/{app}/heartbeat."""
        await self._request("POST", f"/api/v1/apps/{quote(app, safe='')}/heartbeat", {})

    async def publish_event(self, app: str, event: str, payload: object) -> EventReceipt:
        """POST /api/v1/apps/{app}/events."""
        body = await self._request(
            "POST",
            f"/api/v1/apps/{quote(app, safe='')}/events",
            {"event": event, "payload": payload},
            event,
        )
        if not isinstance(body, dict) or not isinstance(body.get("id"), str):
            raise self.unreachable(202, "its receipt isn't the expected JSON")
        try:
            received_at = datetime.fromisoformat(str(body.get("receivedAt")))
        except ValueError:
            raise self.unreachable(202, "its receipt isn't the expected JSON") from None
        return EventReceipt(id=body["id"], received_at=received_at)

    def socket_url(self, app: str) -> str:
        """Where a websocket app connects: ws: for an http: hub and wss: for https:."""
        parts = urlsplit(self.hub)
        scheme = "wss" if parts.scheme == "https" else "ws"
        path = parts.path.rstrip("/") + f"/api/v1/apps/{quote(app, safe='')}/socket"
        return urlunsplit((scheme, parts.netloc, path, "", ""))

    def problem_error(self, status: int, text: str, event: str | None = None) -> KooplaError:
        """The error for a refusal: its problem by code, or unreachable without one."""
        if status >= 500:  # noqa: PLR2004 - a server error
            return self.unreachable(status, f"it answered {status}")
        problem = _parse(text)
        if not (
            isinstance(problem, dict)
            and isinstance(problem.get("code"), str)
            and isinstance(problem.get("detail"), str)
        ):
            return self.unreachable(status, f"it answered {status} without a problem")
        return _problem_error(status, problem, event)

    def unreachable(self, status: int | None, why: str) -> HubUnreachableError:
        """The error for a hub that didn't answer as its API does."""
        hint = " Set KOOPLA_HUB to your hub's URL." if self._hub_from_default else ""
        return HubUnreachableError(
            self.hub, status, f"Can't reach the hub at {self.hub}: {why}.{hint}"
        )

    async def _request(
        self,
        method: Literal["GET", "POST"],
        path: str,
        body: object = None,
        event: str | None = None,
    ) -> object:
        """Sends one request and returns its parsed JSON body, or None for an empty one."""
        if self._closing:
            raise self.unreachable(None, "the app was closed")
        self._in_flight += 1
        try:
            return await self._send(method, path, body, event)
        finally:
            await self._release()

    async def _release(self) -> None:
        """Ends a request, closing the connections when aclose() waits for it."""
        self._in_flight -= 1
        if self._closing and self._in_flight == 0:
            await self._client.aclose()

    async def _send(
        self, method: Literal["GET", "POST"], path: str, body: object, event: str | None
    ) -> object:
        try:
            if body is None:
                response = await self._client.request(method, path)
            else:
                response = await self._client.request(
                    method,
                    path,
                    content=json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode(),
                    headers={"content-type": "application/json"},
                )
        except httpx.TimeoutException as err:
            msg = f"it didn't answer within {REQUEST_TIMEOUT_S:g} seconds"
            raise self.unreachable(None, msg) from err
        except httpx.HTTPError as err:
            raise self.unreachable(None, "the connection failed") from err
        if response.is_success:
            parsed = _parse(response.text)
            if response.text != "" and parsed is _NOT_JSON:
                raise self.unreachable(response.status_code, "its answer isn't JSON")
            return None if parsed is _NOT_JSON else parsed
        raise self.problem_error(response.status_code, response.text, event)


_NOT_JSON: Final = object()


def _parse(text: str) -> object:
    try:
        return json.loads(text)
    except ValueError:
        return _NOT_JSON


def _problem_error(status: int, problem: Mapping[str, object], event: str | None) -> KooplaError:
    """Maps a problem to its error by code, never by status (ADR-0011 §7)."""
    problems = _problems(problem.get("problems"))
    match problem["code"]:
        case "unauthenticated":
            return UnauthenticatedError()
        case "forbidden":
            scope = problem.get("scope")
            return ForbiddenError(scope if isinstance(scope, str) else None, str(problem["detail"]))
        case "version_conflict":
            return VersionConflictError(
                str(problem.get("app", "")), str(problem.get("version", ""))
            )
        case "manifest_invalid":
            return ManifestInvalidError(problems)
        case "event_invalid" if event is not None:
            event_id = problem.get("id")
            return PayloadInvalidError(
                event, problems, event_id if isinstance(event_id, str) else None
            )
        case _:
            return HubError(status, problem)


def _problems(raw: object) -> list[Problem]:
    if not isinstance(raw, list):
        return []
    out: list[Problem] = []
    for p in raw:
        if isinstance(p, dict) and isinstance(p.get("at"), str):
            try:
                code = Code(str(p.get("code")))
            except ValueError:
                code = Code.SCHEMA
            out.append(Problem(code, p["at"], str(p.get("message", ""))))
    return out
