"""Окружение миграций Alembic: адрес базы и метаданные берутся из приложения."""

import asyncio
from logging.config import fileConfig

from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from alembic import context
from app.core.config import Settings
from app.core.db import ensure_database_directory, restrict_created_files
from app.models.base import Base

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


def run_migrations_offline() -> None:
    """Режим --sql: миграции генерируются в скрипт без подключения к базе."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=True,
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    # SQLite не умеет менять колонки и ограничения через ALTER: автогенерация
    # выдаёт пакетные операции (op.batch_alter_table) — таблица пересоздаётся.
    context.configure(connection=connection, target_metadata=target_metadata, render_as_batch=True)

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Обычный режим: создаётся движок, соединение передаётся в контекст миграций."""
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
