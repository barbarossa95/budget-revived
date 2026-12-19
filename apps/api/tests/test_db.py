"""Тесты движка базы данных, прагм SQLite и зависимости `get_session`."""

from pathlib import Path
from typing import Annotated

import httpx
import pytest
from fastapi import Depends
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.api.router import API_PREFIX
from app.core.db import (
    PRIVATE_DIRECTORY_MODE,
    SQLITE_BUSY_TIMEOUT_MS,
    Database,
    ensure_database_directory,
    get_session,
)
from tests.helpers import (
    BASE_URL,
    app_session,
    file_mode,
    get_database,
    make_app,
    running,
    sqlite_url,
)


async def dbapi_connection_of(connection: AsyncConnection) -> object:
    """Физическое соединение с драйвером под соединением SQLAlchemy."""
    return (await connection.get_raw_connection()).dbapi_connection


async def test_each_new_app_connection_gets_sqlite_pragmas_enabled(tmp_path: Path) -> None:
    app = make_app(database_url=sqlite_url(tmp_path / "app.db"))

    async with (
        running(app),
        get_database(app).engine.connect() as first,
        get_database(app).engine.connect() as second,
    ):
        # Два соединения открыты одновременно: пул не может выдать одно физическое
        # соединение обоим, значит слушатель `connect` сработал для каждого из них.
        assert (await dbapi_connection_of(first)) is not (await dbapi_connection_of(second))
        for connection in (first, second):
            foreign_keys = await connection.scalar(text("PRAGMA foreign_keys"))
            journal_mode = await connection.scalar(text("PRAGMA journal_mode"))
            busy_timeout = await connection.scalar(text("PRAGMA busy_timeout"))

            assert foreign_keys == 1
            assert journal_mode == "wal"
            # При занятой базе SQLite ждёт освобождения блокировки, а не сразу падает.
            assert busy_timeout == SQLITE_BUSY_TIMEOUT_MS


def test_database_directory_is_created_for_owner_only(tmp_path: Path) -> None:
    """Каталог базы — 0700 даже при «мягкой» маске процесса (в тестах она 022)."""
    database_file = tmp_path / "nested" / "data" / "app.db"

    ensure_database_directory(sqlite_url(database_file))

    assert file_mode(database_file.parent) == PRIVATE_DIRECTORY_MODE


async def test_app_creates_database_files_for_owner_only(tmp_path: Path) -> None:
    """База, WAL и SHM создаются с правами 0600: данные хранятся в открытом виде."""
    database_file = tmp_path / "data" / "app.db"
    app = make_app(database_url=sqlite_url(database_file))

    async with running(app), app_session(app) as session:
        assert file_mode(database_file.parent) == 0o700
        await session.execute(text("CREATE TABLE sample (id INTEGER PRIMARY KEY)"))
        await session.commit()
        modes = {path.name: file_mode(path) for path in database_file.parent.iterdir()}

    assert modes == {"app.db": 0o600, "app.db-shm": 0o600, "app.db-wal": 0o600}


async def test_missing_database_directory_is_created(tmp_path: Path) -> None:
    database_file = tmp_path / "nested" / "data" / "app.db"

    database = Database(sqlite_url(database_file))
    try:
        async with database.engine.connect() as connection:
            assert await connection.scalar(text("SELECT 1")) == 1
    finally:
        await database.dispose()

    assert database_file.is_file()


async def test_unavailable_database_directory_does_not_break_startup(tmp_path: Path) -> None:
    blocker = tmp_path / "not-a-directory"
    blocker.write_text("", encoding="utf-8")
    app = make_app(database_url=sqlite_url(blocker / "app.db"))

    async with running(app):
        with pytest.raises(OperationalError):
            async with get_database(app).engine.connect():
                pass


@pytest.mark.parametrize(
    "database_url",
    [
        "sqlite+aiosqlite:///:memory:",
        "sqlite+aiosqlite://",
        "sqlite+aiosqlite:///file:app.db?mode=ro",
        "postgresql+asyncpg://user:pass@localhost/db",
    ],
)
def test_directory_is_not_created_without_a_plain_sqlite_file(
    database_url: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)

    ensure_database_directory(database_url)

    assert list(tmp_path.iterdir()) == []


async def test_get_session_provides_working_session(tmp_path: Path) -> None:
    app = make_app(database_url=sqlite_url(tmp_path / "app.db"))

    @app.get(f"{API_PREFIX}/probe")
    async def probe(session: Annotated[AsyncSession, Depends(get_session)]) -> dict[str, int]:
        return {"value": (await session.execute(text("SELECT 1"))).scalar_one()}

    async with running(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
            response = await client.get(f"{API_PREFIX}/probe")

    assert response.status_code == 200
    assert response.json() == {"value": 1}
