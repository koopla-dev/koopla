"""Options and environment variables, to the app's settings (ADR-0011 §3).

Pure: the caller passes the environment in.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal
from urllib.parse import urlsplit

from koopla._errors import ConfigError

if TYPE_CHECKING:
    from collections.abc import Mapping

DEFAULT_HUB: Final = "http://localhost:7400"
"""The address the Docs and "koopla pair" artboards use."""


@dataclass(frozen=True)
class Config:
    """The settings, before connecting checks them."""

    name: str
    manifest: Mapping[str, object] | None
    hub: str
    hub_from_default: bool
    """Whether hub is the default, so an unreachable hub can name KOOPLA_HUB."""
    token: str | None
    url: str | None
    logger: logging.Logger


def read_config(  # noqa: PLR0913 - one per setting, keyword-only
    *,
    name: str,
    manifest: Mapping[str, object] | None,
    hub: str | None,
    token: str | None,
    url: str | None,
    logger: logging.Logger | None,
    env: Mapping[str, str],
) -> Config:
    """Reads each setting from its option, then its variable, then its default.

    An empty variable counts as unset. It never raises.
    """

    def from_env(variable: str) -> str | None:
        return env.get(variable) or None

    chosen_hub = hub if hub is not None else from_env("KOOPLA_HUB")
    return Config(
        name=name,
        manifest=manifest,
        hub=chosen_hub if chosen_hub is not None else DEFAULT_HUB,
        hub_from_default=chosen_hub is None,
        token=token if token is not None else from_env("KOOPLA_TOKEN"),
        url=url if url is not None else from_env("KOOPLA_APP_URL"),
        logger=logger if logger is not None else logging.getLogger("koopla"),
    )


@dataclass(frozen=True)
class Connectable:
    """The settings connecting needs, checked."""

    hub: str
    """An absolute http: or https: URL, without a trailing slash."""
    token: str


def check_config(config: Config) -> Connectable:
    """Checks the token and the hub's URL.

    Raises:
        ConfigError: for a missing token, or a hub URL that isn't an absolute
            http: or https: URL.
    """
    if not config.token:
        msg = "No token: set KOOPLA_TOKEN, which koopla pair saves to .env.local, or pass token."
        raise ConfigError("token", msg)
    _check_http_url(config.hub, "hub", "KOOPLA_HUB")
    return Connectable(hub=config.hub.rstrip("/"), token=config.token)


def check_app_url(url: str | None) -> str | None:
    """Checks an http app's URL, when one is set.

    Raises:
        ConfigError: for a URL that isn't an absolute http: or https: URL.
    """
    if url is not None:
        _check_http_url(url, "url", "KOOPLA_APP_URL")
    return url


def _check_http_url(text: str, setting: Literal["hub", "url"], variable: str) -> None:
    try:
        parts = urlsplit(text)
    except ValueError:
        parts = None
    if parts is None or parts.scheme not in {"http", "https"} or not parts.hostname:
        msg = f'{variable} is "{text}", which isn\'t an absolute http: or https: URL.'
        raise ConfigError(setting, msg)
