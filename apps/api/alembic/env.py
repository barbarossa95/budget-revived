"""Окружение миграций Alembic: адрес базы и метаданные берутся из приложения."""

import asyncio
from logging.config import fileConfig
from typing import Literal

from alembic.autogenerate.api import AutogenContext
from sqlalchemy import event, pool
from sqlalchemy.engine import Connection
from sqlalchemy.engine.interfaces import DBAPIConnection
from sqlalchemy.ext.asyncio import AsyncEngine, async_engine_from_config
from sqlalchemy.pool import ConnectionPoolEntry

# Модели импортируются ради побочного эффекта: регистрируют таблицы в `Base.metadata`.
# Без этого автогенерация не видит схему приложения.
import app.models  # noqa: F401
from alembic import context
from app.core.config import Settings
from app.core.db import ensure_database_directory, restrict_created_files
from app.models.base import Base, UTCDateTime

# Объект конфигурации Alembic с значениями из используемого ini-файла.
config = context.config

if config.config_file_name is not None:
    # Существующие логгеры не отключаем: иначе при запуске миграций из тестов
    # замолкают логгеры pytest и приложения.
    fileConfig(config.config_file_name, disable_existing_loggers=False)

settings = Settings()
# ConfigParser интерпретирует «%» как подстановку — экранируем.
config.set_main_option("sqlalchemy.url", settings.database_url.replace("%", "%%"))
# База, созданная миграциями, с самого начала доступна только владельцу (0700/0600).
restrict_created_files()
ensure_database_directory(settings.database_url)

# Метаданные моделей — для автогенерации миграций (alembic revision --autogenerate).
target_metadata = Base.metadata


def render_item(type_: str, obj: object, autogen_context: AutogenContext) -> str | Literal[False]:
    """Тип `UTCDateTime` в ревизии записывается его базовым типом `sa.DateTime(timezone=True)`.

    Без этого автогенерация вывела бы `app.models.base.UTCDateTime(...)` без импорта, и
    ревизия падала бы при применении. В базе это тот же тип: декоратор меняет только
    преобразование значений в Python, поэтому сравнение с базой расхождений не находит.
    """
    if type_ == "type" and isinstance(obj, UTCDateTime):
        return "sa.DateTime(timezone=True)"
    return False


def run_migrations_offline() -> None:
    """Режим --sql: миграции генерируются в скрипт без подключения к базе."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=True,
        render_item=render_item,
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    # SQLite не умеет менять колонки и ограничения через ALTER: автогенерация
    # выдаёт пакетные операции (op.batch_alter_table) — таблица пересоздаётся.
    # `transactional_ddl` — миграции выполняются в одной транзакции (см.
    # `enable_sqlite_transactional_ddl`): без флага Alembic для SQLite не открывает
    # транзакцию вокруг DDL, и созданная в транзакции драйвера схема откатывалась бы
    # вместо фиксации.
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        render_as_batch=True,
        transactional_ddl=True,
        render_item=render_item,
    )

    with context.begin_transaction():
        context.run_migrations()


def enable_sqlite_transactional_ddl(engine: AsyncEngine) -> None:
    """Миграции SQLite выполняются в транзакции целиком: неудачная откатывается вся.

    Драйвер сам не открывает транзакцию перед DDL (`CREATE`, `ALTER`, `DROP`), и такие
    операторы фиксируются сразу. Неудачная миграция оставляла бы базу наполовину
    изменённой — например, с таблицей `_alembic_tmp_*` после пакетной операции, — и
    каждый следующий запуск падал бы на остатках. Рецепт из документации SQLAlchemy
    («Serializable isolation / Savepoints / Transactional DDL»): драйвер перестаёт
    открывать транзакцию сам, а `BEGIN` отправляется перед первым оператором каждой
    транзакции; `COMMIT` и `ROLLBACK` драйвер выполняет как обычно.
    """
    if engine.dialect.name != "sqlite":
        return

    @event.listens_for(engine.sync_engine, "connect")
    def _disable_automatic_begin(
        dbapi_connection: DBAPIConnection, _connection_record: ConnectionPoolEntry
    ) -> None:
        dbapi_connection.isolation_level = None

    @event.listens_for(engine.sync_engine, "begin")
    def _begin_explicitly(connection: Connection) -> None:
        connection.exec_driver_sql("BEGIN")


async def run_async_migrations() -> None:
    """Обычный режим: создаётся движок, соединение передаётся в контекст миграций."""
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    # Только движок миграций: приложение работает с базей в обычном режиме драйвера.
    enable_sqlite_transactional_ddl(connectable)

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
