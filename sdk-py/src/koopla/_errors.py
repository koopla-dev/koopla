"""The errors the SDK raises (ADR-0011 §7, ADR-0033 §9).

Callers branch with `except` on the class or on `error.code`; messages are
for people.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, ClassVar, Final, Literal

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from koopla_spec.validate import Problem

KooplaErrorCode = Literal[
    "config_invalid",
    "declaration_invalid",
    "manifest_invalid",
    "manifest_mismatch",
    "version_conflict",
    "unauthenticated",
    "forbidden",
    "hub_unreachable",
    "hub_error",
    "payload_invalid",
]
"""The code of every KooplaError. The list is closed."""


class KooplaError(Exception):
    """Every error the SDK raises for the hub, the configuration or a declaration."""

    code: ClassVar[KooplaErrorCode]


class ConfigError(KooplaError):
    """A setting is missing or wrong.

    setting names the Koopla() option, or "transport" when koopla.json's
    transport is one this SDK doesn't carry.
    """

    code = "config_invalid"

    def __init__(
        self, setting: Literal["token", "hub", "url", "manifest", "transport"], message: str
    ) -> None:
        """Holds the setting."""
        super().__init__(message)
        self.setting: Final = setting


class DeclarationError(KooplaError):
    """An action or event was declared, or published, the wrong way."""

    code = "declaration_invalid"

    def __init__(self, declared: str, message: str) -> None:
        """Holds the action or event."""
        super().__init__(message)
        self.declared: Final = declared


class ManifestInvalidError(KooplaError):
    """koopla.json fails the spec's checker, here or at the hub."""

    code = "manifest_invalid"

    def __init__(self, problems: Sequence[Problem]) -> None:
        """Holds the checker's problems."""
        super().__init__(
            f"koopla.json is not a valid manifest:\n{describe(problems)}\nRun koopla init to rebuild it."
        )
        self.problems: Final = tuple(problems)


@dataclass(frozen=True)
class Mismatch:
    """One difference between the code and koopla.json."""

    kind: Literal["app", "action", "event"]
    name: str
    missing_from: Literal["code", "koopla.json"]
    """Where the name is missing: declared in code only, or in koopla.json only."""


class ManifestMismatchError(KooplaError):
    """The app's name, actions or events differ from koopla.json's."""

    code = "manifest_mismatch"

    def __init__(self, mismatches: Sequence[Mismatch]) -> None:
        """Holds every difference."""
        lines = "\n".join(_describe_mismatch(m) for m in mismatches)
        super().__init__(f"The code and koopla.json disagree:\n{lines}")
        self.mismatches: Final = tuple(mismatches)


class VersionConflictError(KooplaError):
    """The hub holds this version with a different document."""

    code = "version_conflict"

    def __init__(self, app: str, version: str) -> None:
        """Holds the app and version the hub has."""
        super().__init__(
            f'The hub already has {app}@{version} with a different koopla.json. Bump "version" in koopla.json.'
        )
        self.app: Final = app
        self.version: Final = version


class UnauthenticatedError(KooplaError):
    """The hub doesn't accept the token."""

    code = "unauthenticated"

    def __init__(self) -> None:
        """Says what to do about it."""
        super().__init__("The hub doesn't accept KOOPLA_TOKEN. Run koopla pair to get a new one.")


class ForbiddenError(KooplaError):
    """The token may not do this."""

    code = "forbidden"

    def __init__(self, scope: str | None, detail: str) -> None:
        """Holds the scope the token lacks, when the hub names it."""
        super().__init__(detail)
        self.scope: Final = scope


class HubUnreachableError(KooplaError):
    """The hub didn't answer, or didn't answer as its API does. The cause is __cause__."""

    code = "hub_unreachable"

    def __init__(self, hub: str, status: int | None, message: str) -> None:
        """Holds the hub's URL and the status it answered with, if any."""
        super().__init__(message)
        self.hub: Final = hub
        self.status: Final = status


class HubError(KooplaError):
    """Any other problem from the hub, including codes added after this SDK."""

    code = "hub_error"

    def __init__(self, status: int, problem: Mapping[str, object]) -> None:
        """Holds the status and the hub's problem document."""
        super().__init__(
            f"The hub answered {status} {problem.get('code')}: {problem.get('detail')}"
        )
        self.status: Final = status
        self.problem: Final = problem


class PayloadInvalidError(KooplaError):
    """An event's payload fails the code's type or the contract."""

    code = "payload_invalid"

    def __init__(self, event: str, problems: Sequence[Problem], id: str | None = None) -> None:  # noqa: A002 - the hub's name for the event's id
        """Holds the event, the problems, and the event's id when the hub recorded it."""
        super().__init__(f"The payload of {event} is not valid:\n{describe(problems)}")
        self.event: Final = event
        self.problems: Final = tuple(problems)
        self.id: Final = id


# The JSON-RPC codes spec §7 lets an app answer with, out of the reserved
# range -32768 to -32000.
_SPEC_CODES: Final = frozenset({-32700, -32600, -32601, -32602, -32603})
_RESERVED: Final = range(-32768, -32000 + 1)


class ActionError(Exception):
    """Raised by an action's handler to answer with a JSON-RPC error.

    It is not a KooplaError: the SDK never raises it.
    """

    def __init__(self, code: int, message: str, data: object = None) -> None:
        """Holds the JSON-RPC error.

        Raises:
            ValueError: for a code that isn't an int, or that is in -32768 to
                -32000 and isn't one of spec §7's five.
        """
        if not isinstance(code, int) or isinstance(code, bool):
            msg = f"the JSON-RPC code {code!r} is not an integer"
            raise ValueError(msg)  # noqa: TRY004 - ADR-0033 §9 names ValueError
        if code in _RESERVED and code not in _SPEC_CODES:
            msg = f"the JSON-RPC code {code} is reserved: use a code outside -32768 to -32000"
            raise ValueError(msg)
        super().__init__(message)
        self.code: Final = code
        self.message: Final = message
        self.data: Final = data


def describe(problems: Sequence[Problem]) -> str:
    """Problems as lines for a message."""
    return "\n".join(f'  {p.code} at "{p.at}": {p.message}' for p in problems)


def _describe_mismatch(m: Mismatch) -> str:
    if m.kind == "app":
        return f'  Koopla(name="{m.name}") isn\'t koopla.json\'s "app"'
    if m.missing_from == "koopla.json":
        return f"  the code declares the {m.kind} {m.name}, which koopla.json doesn't have"
    return f"  koopla.json has the {m.kind} {m.name}, which the code doesn't declare"
