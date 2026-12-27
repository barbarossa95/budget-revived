"""Фикстуры тестов: база на сессию с применёнными миграциями, приложение и клиент."""

import os
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.core.config import Settings
from app.main import create_app
from tests.bot import ScriptedSession, stub_bot_api
from tests.helpers import (
    ALEMBIC_DIR,
    BASE_URL,
    DATA_DIR,
    Api,
    make_test_settings,
    run_alembic,
    running,
    sqlite_url,
)

MakeSettings = Callable[..., Settings]

# Маска типичной оболочки: каталоги 0755, файлы 0644.
SHELL_UMASK = 0o022


@pytest.fixture(autouse=True)
def shell_umask() -> Iterator[None]:
    """Каждый тест начинается с «мягкой» маской процесса.

    Запуск приложения меняет маску на 077 (см. `restrict_created_files`); без сброса
    проверки прав файлов проходили бы сами по себе в зависимости от порядка тестов.
    """
    previous = os.umask(SHELL_UMASK)
    yield
    os.umask(previous)


def snapshot(directory: Path) -> set[tuple[str, int, int]] | None:
    """Состояние каталога без `__pycache__`.

    `None`, если каталога нет, иначе файлы с временем изменения и размером.
    """
    if not directory.exists():
        return None
    return {
        (str(entry.relative_to(directory)), entry.stat().st_mtime_ns, entry.stat().st_size)
        for entry in sorted(directory.rglob("*"))
        if entry.is_file() and "__pycache__" not in entry.parts
    }


@pytest.fixture(scope="session", autouse=True)
def project_directories_stay_untouched() -> Iterator[None]:
    """Тесты работают только с временными базами и копиями и не должны трогать
    `apps/api/data` и `apps/api/alembic` (в частности, не оставлять там ревизий)."""
    before = {directory: snapshot(directory) for directory in (DATA_DIR, ALEMBIC_DIR)}
    yield
    for directory, state in before.items():
        assert snapshot(directory) == state, (
            f"Тесты изменили каталог {directory}: проверьте, что каждая база теста и каждая "
            "сгенерированная ревизия лежат во временном каталоге (и что рядом не работает "
            "сервер разработки)"
        )


@pytest.fixture(scope="session")
def database_url(tmp_path_factory: pytest.TempPathFactory) -> str:
    """Файловая база SQLite на тестовую сессию; схема создаётся миграциями Alembic."""
    database_file = tmp_path_factory.mktemp("database") / "test.db"
    url = sqlite_url(database_file)

    result = run_alembic(url, "upgrade", "head")

    assert result.returncode == 0, result.stderr
    return url


@pytest.fixture
def make_settings(database_url: str) -> MakeSettings:
    """Фабрика тестовых настроек: по умолчанию окружение `test` и сессионная база."""

    def factory(**overrides: Any) -> Settings:
        return make_test_settings(database_url=database_url, **overrides)

    return factory


@pytest.fixture
def app(make_settings: MakeSettings) -> FastAPI:
    return create_app(make_settings())


@pytest.fixture
def api(make_settings: MakeSettings) -> Api:
    """Клиент к приложению с отклонениями настроек: `async with api(jwt_secret=None) as …`.

    База — сессионная (схема из миграций), lifespan выполнен — как у фикстуры `client`.
    """

    @asynccontextmanager
    async def open_api(**overrides: Any) -> AsyncIterator[tuple[FastAPI, httpx.AsyncClient]]:
        app = create_app(make_settings(**overrides))
        async with running(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
                yield app, client

    return open_api


@pytest_asyncio.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    """HTTP-клиент для приложения с выполненным lifespan (движок базы создан)."""
    async with running(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
            yield client


@pytest.fixture(autouse=True)
def offline_bot_api(monkeypatch: pytest.MonkeyPatch) -> Iterator[ScriptedSession]:
    """Ни один тест не обращается к настоящему Bot API: сессия бота подменена сценарной
    по умолчанию, а пауза повтора подключения сокращена. Приложение, которому нужен
    готовый бот, запускают с `telegram_bot_updates="polling"` и ждут `wait_bot_ready(app)`."""
    yield stub_bot_api(monkeypatch)


@pytest.fixture
def bot_api(offline_bot_api: ScriptedSession) -> ScriptedSession:
    """Сценарная сессия Bot API текущего теста — для ответов по сценарию (`script`)."""
    return offline_bot_api
