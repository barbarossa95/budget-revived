"""Настройки приложения из переменных окружения и локального файла `.env`."""

import json
from typing import Annotated, Literal

from pydantic import BeforeValidator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

AppEnv = Literal["dev", "test", "prod"]
LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]

DEFAULT_DATABASE_URL = "sqlite+aiosqlite:///./data/app.db"
DEFAULT_CORS_ORIGINS = "http://localhost:5173"


def _parse_origins(value: object) -> object:
    """Принимает JSON-массив либо список источников через запятую."""
    if not isinstance(value, str):
        return value
    value = value.strip()
    if not value:
        return []
    if value.startswith("["):
        return json.loads(value)
    return [origin.strip() for origin in value.split(",") if origin.strip()]


def _normalize_log_level(value: object) -> object:
    """Приводит имя уровня к верхнему регистру: `info` и `INFO` равнозначны."""
    return value.strip().upper() if isinstance(value, str) else value


class Settings(BaseSettings):
    """Настройки приложения; переменные окружения имеют приоритет над `.env`."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: AppEnv = "dev"
    database_url: str = DEFAULT_DATABASE_URL
    cors_origins: Annotated[list[str], NoDecode, BeforeValidator(_parse_origins)] = [
        DEFAULT_CORS_ORIGINS
    ]
    log_level: Annotated[LogLevel, BeforeValidator(_normalize_log_level)] = "INFO"
