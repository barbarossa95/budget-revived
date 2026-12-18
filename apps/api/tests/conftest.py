"""Фикстуры тестов: база на сессию с применёнными миграциями, приложение и клиент."""

from collections.abc import AsyncIterator, Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.core.config import Settings
from app.main import create_app
from tests.helpers import (
    BASE_URL,
    DATA_DIR,
    make_test_settings,
    run_alembic,
    running,
    sqlite_url,
)

MakeSettings = Callable[..., Settings]


def snapshot(directory: Path) -> set[tuple[str, int, int]] | None:
    """Состояние каталога: `None`, если его нет, иначе файлы с временем изменения и размером."""
    if not directory.exists():
        return None
    return {
        (str(entry.relative_to(directory)), entry.stat().st_mtime_ns, entry.stat().st_size)
        for entry in sorted(directory.rglob("*"))
        if entry.is_file()
    }


@pytest.fixture(scope="session", autouse=True)
def project_data_directory_stays_untouched() -> Iterator[None]:
    """Тесты работают только с временными базами и не должны трогать `apps/api/data`."""
    before = snapshot(DATA_DIR)
    yield
    assert snapshot(DATA_DIR) == before, (
        "Тесты изменили каталог apps/api/data: проверьте, что каждая база теста лежит "
        "во временном каталоге (и что рядом не работает сервер разработки)"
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


@pytest_asyncio.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    """HTTP-клиент для приложения с выполненным lifespan (движок базы создан)."""
    async with running(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
            yield client
