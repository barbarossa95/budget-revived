"""Вспомогательные функции для тестов: настройки, база данных, миграции, lifespan."""

import os
import sqlite3
import subprocess
import sys
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager, closing
from datetime import timedelta
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import TEST_JWT_SECRET, Settings
from app.core.db import Database
from app.main import create_app
from app.models.user import User

API_DIR = Path(__file__).resolve().parents[1]
ALEMBIC_DIR = API_DIR / "alembic"
REPO_DIR = API_DIR.parents[1]
DATA_DIR = API_DIR / "data"
BASE_URL = "http://testserver"
DEFAULT_CORS_ORIGINS = ["http://localhost:5173"]
# Нулевое смещение — признак осознанной метки UTC в ответах и в базе (`utcoffset()`: не
# `None` у наивной даты и не смещение локальной зоны).
UTC_OFFSET = timedelta(0)
# База по умолчанию — в памяти: тесту, которому нужна файловая база, её адрес выдаёт
# фикстура `database_url` (или тест передаёт его явно), поэтому `apps/api/data`
# никогда не затрагивается.
DEFAULT_TEST_DATABASE_URL = "sqlite+aiosqlite:///:memory:"

# Токен бота для тестов: фиктивное значение вида настоящего. Не секрет. Ключ JWT
# (`TEST_JWT_SECRET`) объявлен в `app/core/config.py` — среди ключей, непригодных
# для `prod`, — и здесь только переимпортируется: им подписывают токены все тесты.
TEST_BOT_TOKEN = "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw"  # noqa: S105 — фиктивный токен

# mypy собирает сигнатуру __init__ из полей модели и не видит служебных аргументов
# pydantic-settings (`_env_file`), поэтому вызов типизируем вручную.
load_settings: Callable[..., Settings] = Settings


def settings(**values: Any) -> Settings:
    """Настройки приложения без чтения локального `.env`."""
    return load_settings(_env_file=None, **values)


def make_test_settings(**overrides: Any) -> Settings:
    """Настройки по умолчанию для тестов (`test`, без лишних логов) с отклонениями.

    Токен бота и ключ JWT — тестовые (производственный код проверяет их так же,
    как настоящие), заглушка входа по умолчанию выключена.
    """
    values: dict[str, Any] = {
        "app_env": "test",
        "database_url": DEFAULT_TEST_DATABASE_URL,
        "cors_origins": list(DEFAULT_CORS_ORIGINS),
        "log_level": "WARNING",
        "telegram_bot_token": TEST_BOT_TOKEN,
        "telegram_bot_updates": "off",
        "jwt_secret": TEST_JWT_SECRET,
        "dev_auth_enabled": False,
    }
    values.update(overrides)
    if values["app_env"] == "prod" and "telegram_bot_updates" not in overrides:
        # В `prod` с токеном бота опрос обязателен — иначе lifespan остановит приложение;
        # сессия Bot API в тестах подменена (автоматическая фикстура в conftest.py).
        values["telegram_bot_updates"] = "polling"
    return settings(**values)


def make_app(**overrides: Any) -> FastAPI:
    return create_app(make_test_settings(**overrides))


def sqlite_url(path: Path) -> str:
    return f"sqlite+aiosqlite:///{path}"


def child_environment(**variables: str) -> dict[str, str]:
    """Окружение дочернего процесса: как у теста, но с заданными переменными приложения.

    `CORS_ORIGINS` и переменные аутентификации и совместного доступа не наследуются:
    проверки запуска и команд без них не должны зависеть от оболочки, в которой запущен
    pytest.
    """
    environment = dict(os.environ)
    for name in (
        "CORS_ORIGINS",
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_BOT_UPDATES",
        "TELEGRAM_LOGIN_REQUEST_TTL_SECONDS",
        "JWT_SECRET",
        "JWT_EXPIRES_SECONDS",
        "INVITE_EXPIRES_SECONDS",
        "DEV_AUTH_ENABLED",
    ):
        environment.pop(name, None)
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


def rendered_log(caplog: pytest.LogCaptureFixture) -> str:
    """Все записи журнала в том виде, в каком их выводит обработчик, — вместе с трейсбеками."""
    return "".join(f"{caplog.handler.format(record)}\n" for record in caplog.records)


def get_database(app: FastAPI) -> Database:
    database: Database = app.state.database
    return database


# Клиент к приложению, собранному с отклонениями настроек (фикстура `api` в conftest.py).
Api = Callable[..., AbstractAsyncContextManager[tuple[FastAPI, "httpx.AsyncClient"]]]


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


async def count_users(app: FastAPI, telegram_id: int) -> int:
    """Сколько строк `users` с таким `telegram_id` в базе приложения.

    База у тестов общая, поэтому счёт всегда идёт по своему уникальному `telegram_id`.
    """
    statement = select(func.count()).select_from(User).where(User.telegram_id == telegram_id)
    async with app_session(app) as session:
        return (await session.execute(statement)).scalar_one()
