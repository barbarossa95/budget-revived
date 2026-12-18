"""Тесты настроек приложения."""

from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from app.core.config import DEFAULT_DATABASE_URL, Settings
from tests.helpers import load_settings

ENV_VARS = ("APP_ENV", "DATABASE_URL", "CORS_ORIGINS", "LOG_LEVEL")


@pytest.fixture(autouse=True)
def clean_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Значения из окружения разработчика не должны влиять на проверки по умолчанию."""
    for name in ENV_VARS:
        monkeypatch.delenv(name, raising=False)


def make_settings(**overrides: Any) -> Settings:
    return load_settings(_env_file=None, **overrides)


def test_defaults() -> None:
    settings = make_settings()

    assert settings.app_env == "dev"
    assert settings.database_url == DEFAULT_DATABASE_URL == "sqlite+aiosqlite:///./data/app.db"
    assert settings.cors_origins == ["http://localhost:5173"]
    assert settings.log_level == "INFO"


def test_environment_overrides_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:////tmp/other.db")
    monkeypatch.setenv("CORS_ORIGINS", "https://one.example, https://two.example")
    monkeypatch.setenv("LOG_LEVEL", "debug")

    settings = make_settings()

    assert settings.app_env == "prod"
    assert settings.database_url == "sqlite+aiosqlite:////tmp/other.db"
    assert settings.cors_origins == ["https://one.example", "https://two.example"]
    assert settings.log_level == "DEBUG"


def test_cors_origins_accepts_json_array(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", '["https://one.example", "https://two.example"]')

    assert make_settings().cors_origins == ["https://one.example", "https://two.example"]


def test_cors_origins_empty_value_disables_cors(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "")

    assert make_settings().cors_origins == []


def test_invalid_app_env_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "staging")

    with pytest.raises(ValidationError):
        make_settings()


def test_invalid_log_level_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOG_LEVEL", "VERBOSE")

    with pytest.raises(ValidationError):
        make_settings()


def test_init_arguments_win_over_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "prod")

    assert make_settings(app_env="test").app_env == "test"


def test_env_file_is_read_and_environment_wins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        "APP_ENV=test\nDATABASE_URL=sqlite+aiosqlite:///./from-env-file.db\nUNKNOWN=1\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:///./from-environment.db")

    settings = load_settings(_env_file=env_file)

    assert settings.app_env == "test"
    assert settings.database_url == "sqlite+aiosqlite:///./from-environment.db"
