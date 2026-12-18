"""База данных: асинхронный движок, фабрика сессий и зависимость для запросов."""

import logging
from collections.abc import AsyncIterator
from pathlib import Path

from fastapi import Request
from sqlalchemy import event
from sqlalchemy.engine import make_url
from sqlalchemy.engine.interfaces import DBAPIConnection
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import ConnectionPoolEntry

logger = logging.getLogger(__name__)

SQLITE_PRAGMAS = ("PRAGMA foreign_keys=ON", "PRAGMA journal_mode=WAL")


def ensure_database_directory(database_url: str) -> None:
    """Создаёт каталог для файла SQLite.

    Для остальных СУБД, а также для `:memory:` и пустого пути ничего не делает.
    """
    url = make_url(database_url)
    database = url.database
    if (
        url.get_backend_name() != "sqlite"
        or not database
        or database == ":memory:"
        or database.startswith("file:")
    ):
        return
    Path(database).parent.mkdir(parents=True, exist_ok=True)


def _enable_sqlite_pragmas(engine: AsyncEngine) -> None:
    """Применяет прагмы к каждому новому соединению с SQLite.

    `foreign_keys=ON` — SQLite не контролирует внешние ключи, пока их не включить;
    `journal_mode=WAL` — чтение не блокируется на время записи.
    """
    if engine.dialect.name != "sqlite":
        return

    @event.listens_for(engine.sync_engine, "connect")
    def set_pragmas(
        dbapi_connection: DBAPIConnection, _connection_record: ConnectionPoolEntry
    ) -> None:
        cursor = dbapi_connection.cursor()
        try:
            for pragma in SQLITE_PRAGMAS:
                cursor.execute(pragma)
        finally:
            cursor.close()


class Database:
    """Движок и фабрика сессий одного запущенного приложения."""

    engine: AsyncEngine
    session_factory: async_sessionmaker[AsyncSession]

    def __init__(self, database_url: str) -> None:
        try:
            ensure_database_directory(database_url)
        except OSError:
            # Не прерываем запуск: недоступность базы будет видна в GET /api/health.
            logger.exception("Не удалось создать каталог для файла базы данных")
        self.engine = create_async_engine(database_url)
        _enable_sqlite_pragmas(self.engine)
        self.session_factory = async_sessionmaker(self.engine, expire_on_commit=False)

    async def dispose(self) -> None:
        await self.engine.dispose()


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """Выдаёт одну сессию на запрос; движок берётся из состояния приложения."""
    database: Database = request.app.state.database
    async with database.session_factory() as session:
        yield session
