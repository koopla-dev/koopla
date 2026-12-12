"""Options, then environment variables, then defaults (ADR-0011 §3, ADR-0033 §4)."""

from __future__ import annotations

import logging

import pytest
from koopla import ConfigError, Koopla
from koopla._config import DEFAULT_HUB, check_app_url, check_config, read_config


def config(env: dict[str, str] | None = None, **options: object) -> object:
    defaults: dict[str, object] = {
        "name": "shop",
        "manifest": None,
        "hub": None,
        "token": None,
        "url": None,
        "logger": None,
    }
    return read_config(**{**defaults, **options}, env=env or {})  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("setting", "variable", "default"),
    [
        ("hub", "KOOPLA_HUB", DEFAULT_HUB),
        ("token", "KOOPLA_TOKEN", None),
        ("url", "KOOPLA_APP_URL", None),
    ],
)
def test_option_over_environment_over_default(
    setting: str, variable: str, default: str | None
) -> None:
    assert getattr(config(), setting) == default
    assert getattr(config({variable: ""}), setting) == default
    assert getattr(config({variable: "http://from-env"}), setting) == "http://from-env"
    assert (
        getattr(config({variable: "http://from-env"}, **{setting: "http://option"}), setting)
        == "http://option"
    )


def test_the_default_hub_is_remembered() -> None:
    assert config().hub_from_default is True  # type: ignore[attr-defined]
    assert config({"KOOPLA_HUB": "http://hub"}).hub_from_default is False  # type: ignore[attr-defined]


def test_the_default_logger() -> None:
    assert config().logger is logging.getLogger("koopla")  # type: ignore[attr-defined]


def test_no_token() -> None:
    with pytest.raises(ConfigError) as caught:
        check_config(config())  # type: ignore[arg-type]
    assert caught.value.setting == "token"
    assert caught.value.code == "config_invalid"


@pytest.mark.parametrize("hub", ["localhost:7400", "ftp://hub", "http://", "not a url"])
def test_a_bad_hub_url(hub: str) -> None:
    with pytest.raises(ConfigError) as caught:
        check_config(config(hub=hub, token="t"))  # type: ignore[arg-type]
    assert caught.value.setting == "hub"
    assert "KOOPLA_HUB" in str(caught.value)


def test_a_hub_url_loses_its_trailing_slash() -> None:
    assert check_config(config(hub="https://hub.example/", token="t")).hub == "https://hub.example"  # type: ignore[arg-type]


def test_a_bad_app_url() -> None:
    with pytest.raises(ConfigError) as caught:
        check_app_url("/koopla")
    assert caught.value.setting == "url"
    assert check_app_url(None) is None


def test_koopla_raises_for_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    for variable in ("KOOPLA_HUB", "KOOPLA_TOKEN", "KOOPLA_APP_URL"):
        monkeypatch.delenv(variable, raising=False)
    app = Koopla(name="shop")
    assert app.name == "shop"
    assert app.connection == "idle"


def test_koopla_reads_the_environment_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KOOPLA_TOKEN", "kpl_1")
    app = Koopla(name="shop")
    monkeypatch.setenv("KOOPLA_TOKEN", "kpl_2")
    assert app._config.token == "kpl_1"
