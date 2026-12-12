"""koopla: join a Koopla hub from a Python app (ADR-0033).

Declare actions and events on a Koopla, mount koopla.fastapi.router or
koopla.flask.blueprint, and publish events with publish or apublish.
"""

from importlib.metadata import version as _version

from koopla_spec.validate import Problem

from koopla._app import ConnectionState, Event, Koopla
from koopla._call import Action, Call
from koopla._errors import (
    ActionError,
    ConfigError,
    DeclarationError,
    ForbiddenError,
    HubError,
    HubUnreachableError,
    KooplaError,
    KooplaErrorCode,
    ManifestInvalidError,
    ManifestMismatchError,
    Mismatch,
    PayloadInvalidError,
    UnauthenticatedError,
    VersionConflictError,
)
from koopla._hub import EventReceipt
from koopla._serve import Answer

__version__ = _version("koopla")

__all__ = [
    "Action",
    "ActionError",
    "Answer",
    "Call",
    "ConfigError",
    "ConnectionState",
    "DeclarationError",
    "Event",
    "EventReceipt",
    "ForbiddenError",
    "HubError",
    "HubUnreachableError",
    "Koopla",
    "KooplaError",
    "KooplaErrorCode",
    "ManifestInvalidError",
    "ManifestMismatchError",
    "Mismatch",
    "PayloadInvalidError",
    "Problem",
    "UnauthenticatedError",
    "VersionConflictError",
    "__version__",
]
