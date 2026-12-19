"""Вспомогательные функции для тестов: настройки, база данных, миграции, lifespan."""

import os
import sqlite3
import subprocess
import sys
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager, closing
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.db import Database
from app.main import create_app

API_DIR = Path(__file__).resolve().parents[1]
ALEMBIC_DIR = API_DIR / "alembic"
REPO_DIR = API_DIR.parents[1]
DATA_DIR = API_DIR / "data"
BASE_URL = "http://testserver"
DEFAULT_CORS_ORIGINS = ["http://localhost:5173"]
# База по умолчанию — в памяти: тесту, которому нужна файловая база, её адрес выдаёт
# фикстура `database_url` (или тест передаёт его явно), поэтому `apps/api/data`
# никогда не затрагивается.
DEFAULT_TEST_DATABASE_URL = "sqlite+aiosqlite:///:memory:"

# mypy собирает сигнатуру __init__ из полей модели и не видит служебных аргументов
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


def child_environment(**variables: str) -> dict[str, str]:
    """Окружение дочернего процесса: как у теста, но с заданными переменными приложения.

    `CORS_ORIGINS` не наследуется: проверки запуска и команд без этой переменной
    не должны зависеть от оболочки, в которой запущен pytest.
    """
    environment = dict(os.environ)
    environment.pop("CORS_ORIGINS", None)
    environment.update(variables)
    return environment


def alembic_environment(database_url: str, env: Mapping[str, str] | None = None) -> dict[str, str]:
    """Окружение дочернего процесса с командой Alembic.

    Каталог окружения — в PATH: хуки alembic.ini вызывают `ruff` по имени даже тогда,
    когда pytest запущен интерпретатором без активированного окружения.
    """
    child_env = {
        **os.environ,
        "PATH": f"{Path(sys.executable).parent}{os.pathsep}{os.environ.get('PATH', '')}",
        "APP_ENV": "test",
        "DATABASE_URL": database_url,
    }
    child_env.update(env or {})
    return child_env


def run_alembic(
    database_url: str,
    *command: str,
    cwd: Path = API_DIR,
    env: Mapping[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    """Запускает команду Alembic отдельным процессом — так же, как из терминала."""
    return subprocess.run(
        [sys.executable, "-m", "alembic", *command],
        cwd=cwd,
        env=alembic_environment(database_url, env),
        capture_output=True,
        text=True,
        check=False,
    )


def sqlite_rows(database_file: Path, query: str, *parameters: object) -> list[tuple[Any, ...]]:
    """Выполняет запрос к файлу базы стандартным `sqlite3` и возвращает все строки.

    Значения в запрос передаются параметрами (`?`), а не подстановкой в строку.
    """
    with closing(sqlite3.connect(database_file)) as connection:
        return connection.execute(query, parameters).fetchall()


def sqlite_tables(database_file: Path) -> list[str]:
    rows = sqlite_rows(
        database_file, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
    )
    return [name for (name,) in rows]


def file_mode(path: Path) -> int:
    """Права доступа к файлу или каталогу (биты без типа и sticky-битов)."""
    return os.stat(path).st_mode & 0o777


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
