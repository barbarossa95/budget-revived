"""Вспомогательные функции для тестов: настройки, база данных, миграции, lifespan."""

import os
import sqlite3
import subprocess
import sys
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.db import Database
from app.main import create_app

API_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = API_DIR / "data"
BASE_URL = "http://testserver"
DEFAULT_CORS_ORIGINS = ["http://localhost:5173"]
# База по умолчанию — в памяти: тесту, которому нужна файловая база, её адрес выдаёт
# фикстура `database_url` (или тест передаёт его явно), поэтому `apps/api/data`
# никогда не затрагивается.
DEFAULT_TEST_DATABASE_URL = "sqlite+aiosqlite:///:memory:"

# mypy собирает сигнатуру __init__ из полей модели и не видит служебные аргументы
# pydantic-settings (`_env_file`), поэтому вызов типизируем вручную.
load_settings: Callable[..., Settings] = Settings


def settings(**values: Any) -> Settings:
    """Настройки приложения без чтения локального `.env`."""
    return load_settings(_env_file=None, **values)


def make_test_settings(**overrides: Any) -> Settings:
    """Настройки по умолчанию для тестов (`test`, без лишних логов) с отклонениями."""
    values: dict[str, Any] = {
        "app_env": "test",
        "database_url": DEFAULT_TEST_DATABASE_URL,
        "cors_origins": list(DEFAULT_CORS_ORIGINS),
        "log_level": "WARNING",
    }
    values.update(overrides)
    return settings(**values)


def make_app(**overrides: Any) -> FastAPI:
    return create_app(make_test_settings(**overrides))


def sqlite_url(path: Path) -> str:
    return f"sqlite+aiosqlite:///{path}"


def run_alembic(database_url: str, *command: str) -> subprocess.CompletedProcess[str]:
    """Запускает команду Alembic отдельным процессом — так же, как из терминала."""
    return subprocess.run(
        [sys.executable, "-m", "alembic", *command],
        cwd=API_DIR,
        env={**os.environ, "APP_ENV": "test", "DATABASE_URL": database_url},
        capture_output=True,
        text=True,
        check=False,
    )


def sqlite_tables(database_file: Path) -> list[str]:
    with sqlite3.connect(database_file) as connection:
        rows = connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
        ).fetchall()
    return [name for (name,) in rows]


def get_database(app: FastAPI) -> Database:
    database: Database = app.state.database
    return database


@asynccontextmanager
async def running(app: FastAPI) -> AsyncIterator[None]:
    """Запускает приложение (выполняет lifespan) и корректно останавливает его."""
    lifespan = cast("AbstractAsyncContextManager[None]", app.router.lifespan_context(app))
    async with lifespan:
        yield


@asynccontextmanager
async def app_session(app: FastAPI) -> AsyncIterator[AsyncSession]:
    """Сессия из фабрики, созданной приложением при старте."""
    async with get_database(app).session_factory() as session:
        yield session
