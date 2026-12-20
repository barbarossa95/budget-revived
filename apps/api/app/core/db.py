"""База данных: асинхронный движок, фабрика сессий и зависимость для запросов."""

import logging
import os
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

# `foreign_keys=ON` — SQLite не контролирует внешние ключи, пока их не включить;
# `journal_mode=WAL` — чтение не блокируется на время записи;
# `busy_timeout=5000` — при занятой базе (другой писатель держит блокировку) SQLite ждёт
# до 5 секунд вместо немедленной ошибки `database is locked`.
SQLITE_BUSY_TIMEOUT_MS = 5000
SQLITE_PRAGMAS = (
    "PRAGMA foreign_keys=ON",
    "PRAGMA journal_mode=WAL",
    f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS}",
)

# База хранит данные семьи в открытом виде: каталог и файлы доступны только владельцу.
PRIVATE_DIRECTORY_MODE = 0o700
PRIVATE_UMASK = 0o077


def restrict_created_files() -> None:
    """Новые файлы процесса (база, WAL/SHM) будут доступны только владельцу.

    Файлы SQLite создаёт сама библиотека, поэтому права задаются маской процесса:
    каталоги получаются `0700`, файлы — `0600`, независимо от `umask` оболочки.
    Вызывается при старте приложения и в окружении миграций.
    """
    os.umask(PRIVATE_UMASK)


def ensure_database_directory(database_url: str) -> None:
    """Создаёт каталог для файла SQLite с правами `0700` (доступ только владельцу).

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
    Path(database).parent.mkdir(mode=PRIVATE_DIRECTORY_MODE, parents=True, exist_ok=True)


def _enable_sqlite_pragmas(engine: AsyncEngine) -> None:
    """Применяет прагмы к каждому новому соединению с SQLite.

    `foreign_keys=ON` — SQLite не контролирует внешние ключи, пока их не включить;
    `journal_mode=WAL` — чтение не блокируется на время записи;
    `busy_timeout` — SQLite ждёт освобождения блокировки, а не сразу падает.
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
        # `hide_parameters`: значения параметров SQL (имя пользователя, идентификатор
        # Telegram, хеш токена приглашения) не попадают ни в сообщение ошибки SQLAlchemy,
        # ни в журнал — ни через обработчик необработанных исключений, ни через трейсбек
        # сервера. Журнал самого драйвера (`aiosqlite` пишет операторы с параметрами на
        # уровне DEBUG) ограничен предупреждениями при сборке приложения (`_configure_logging`
        # в `app/main.py`).
        self.engine = create_async_engine(database_url, hide_parameters=True)
        _enable_sqlite_pragmas(self.engine)
        self.session_factory = async_sessionmaker(self.engine, expire_on_commit=False)

    async def dispose(self) -> None:
        await self.engine.dispose()


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """Выдаёт одну сессию на запрос; движок берётся из состояния приложения.

    Сессия не фиксирует изменения сама: маршрут, который пишет в базу, обязан вызвать
    `session.commit()` явно (обычно — один раз, после всех изменений). Незафиксированная
    транзакция откатывается при закрытии сессии в конце запроса.
    """
    database: Database = request.app.state.database
    async with database.session_factory() as session:
        yield session
