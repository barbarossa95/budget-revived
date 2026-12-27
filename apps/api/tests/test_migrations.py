"""Тесты конвейера миграций Alembic."""

import ast
import shutil
import sqlite3
import subprocess
import sys
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy.dialects import sqlite

from app.core.db import PRIVATE_DIRECTORY_MODE, Database
from app.models.account import Account, AccountShare
from app.models.account_invite import AccountInvite
from app.models.operation import Operation
from app.models.telegram_login_request import LoginRequest
from app.models.user import User
from tests.helpers import (
    ALEMBIC_DIR,
    API_DIR,
    REPO_DIR,
    alembic_environment,
    file_mode,
    run_alembic,
    sqlite_rows,
    sqlite_tables,
    sqlite_url,
)

# Таблицы чистой базы после `upgrade head`: служебная таблица Alembic и таблицы ревизий
# (`users`, `accounts`, `account_invites`, `account_shares`, `operations`,
# `telegram_login_requests`) — по имени.
TABLES_AT_HEAD = [
    "account_invites",
    "account_shares",
    "accounts",
    "alembic_version",
    "operations",
    "telegram_login_requests",
    "users",
]

# Однодневная модель: живёт только во временном каталоге и в метаданных дочернего
# процесса, поэтому в реальном приложении и в контракте ничего не появляется.
PROBE_MODEL_V1 = """
from sqlalchemy import Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class Probe(Base):
    __tablename__ = "probe"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
"""
# Та же таблица после изменения модели: уникальное ограничение и обязательная
# колонка со значением по умолчанию.
PROBE_MODEL_V2 = """
from sqlalchemy import Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class Probe(Base):
    __tablename__ = "probe"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(50), unique=True)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
"""

# Загружает однодневную модель (она регистрирует таблицу в `Base.metadata`) и в том же
# процессе запускает настоящий интерфейс командной строки Alembic.
ALEMBIC_RUNNER = """
import sys

import throwaway  # noqa: F401

from alembic.config import main

main(argv=sys.argv[1:], prog="alembic")
"""

# Колонки `probe` после первой миграции: имя, тип, обязательность, значение по умолчанию.
# `Mapped[str]` без `Optional` даёт `NOT NULL` (у `id` — первичный ключ).
PROBE_COLUMNS_V1 = [
    ("id", "INTEGER", 1, None),
    ("name", "VARCHAR(50)", 1, None),
]

# Ручные ревизии для проверки отката: таблица с данными, затем пакетная миграция,
# за которой следует оператор с ошибкой.
CREATE_ITEMS_REVISION = '''\
"""create items"""

import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None


def upgrade() -> None:
    op.create_table(
        "items",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("name", sa.String(length=50), nullable=False),
    )
    op.execute("INSERT INTO items (id, name) VALUES (1, 'a'), (2, 'b')")


def downgrade() -> None:
    op.drop_table("items")
'''
# Пакетная операция пересоздаёт таблицу (SQLite не умеет добавлять ограничения
# через ALTER), поэтому после неё в базе появляется `_alembic_tmp_items`.
FAILING_STATEMENT = '    op.execute("INSERT INTO no_such_table (id) VALUES (1)")\n'
BROKEN_BATCH_REVISION = f'''\
"""alter items: batch operation followed by a failing statement"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade() -> None:
    with op.batch_alter_table("items") as batch_op:
        batch_op.create_unique_constraint("uq_items_name", ["name"])
{FAILING_STATEMENT}

def downgrade() -> None:
    pass
'''


@pytest.fixture
def sandbox(tmp_path: Path) -> Path:
    """Временная копия окружения миграций.

    Настоящие `env.py`, шаблон ревизии, `alembic.ini` и настройки линтера, но каталог
    ревизий и вся работа — во временном каталоге.
    """
    project = tmp_path / "sandbox"
    (project / "alembic").mkdir(parents=True)
    for name in ("env.py", "script.py.mako"):
        shutil.copy(ALEMBIC_DIR / name, project / "alembic" / name)
    shutil.copy(API_DIR / "alembic.ini", project / "alembic.ini")
    shutil.copy(API_DIR / "pyproject.toml", project / "pyproject.toml")
    return project


def write_model(project: Path, source: str) -> None:
    (project / "throwaway.py").write_text(source.lstrip("\n"), encoding="utf-8")


def run_with_model(
    project: Path, database_url: str, *command: str
) -> subprocess.CompletedProcess[str]:
    """`alembic <command>` во временном проекте с загруженной однодневной моделью."""
    return subprocess.run(
        [sys.executable, "-c", ALEMBIC_RUNNER, *command],
        cwd=project,
        env=alembic_environment(database_url),
        capture_output=True,
        text=True,
        check=False,
    )


def revision_files(project: Path) -> list[Path]:
    return sorted((project / "alembic" / "versions").glob("*.py"))


def migration_functions(path: Path) -> dict[str, list[str]]:
    """Операторы верхнего уровня `upgrade` и `downgrade` ревизии (без docstring) — по именам.

    У пустой ревизии в каждой функции только `pass`.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"))
    functions: dict[str, list[str]] = {}
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in ("upgrade", "downgrade"):
            body = node.body[1:] if ast.get_docstring(node) is not None else node.body
            functions[node.name] = [type(statement).__name__ for statement in body]
    return functions


def repository_alembic_files() -> list[str]:
    """Файлы каталога миграций репозитория (без байткода): тест не должен их менять."""
    return sorted(
        str(path.relative_to(ALEMBIC_DIR))
        for path in ALEMBIC_DIR.rglob("*")
        if path.is_file() and "__pycache__" not in path.parts
    )


def table_columns(database_file: Path, table: str) -> list[tuple[str, str, int, str | None]]:
    """Колонки таблицы: имя, тип, обязательность (`notnull`) и значение по умолчанию."""
    return [
        (str(name), str(column_type), int(notnull), default)
        for name, column_type, notnull, default in sqlite_rows(
            database_file,
            'SELECT name, type, "notnull", dflt_value FROM pragma_table_info(?)',
            table,
        )
    ]


def table_definition(database_file: Path, table: str) -> str:
    """SQL-определение таблицы (`CREATE TABLE`) так, как оно хранится в базе."""
    (definition,) = sqlite_rows(
        database_file, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table
    )
    return str(definition[0])


def unique_constraint_columns(database_file: Path, table: str) -> set[str]:
    """Колонки, на которых стоят уникальные ограничения таблицы.

    Само имя ограничения SQLite в `pragma_index_list` не показывает (внутренний индекс
    всегда называется `sqlite_autoindex_*`), поэтому имя проверяется в определении таблицы.
    """
    return {
        str(column)
        for (column,) in sqlite_rows(
            database_file,
            "SELECT ii.name FROM pragma_index_list(?) AS il JOIN pragma_index_info(il.name) AS ii "
            "WHERE il.\"unique\" = 1 AND il.origin = 'u'",
            table,
        )
    }


def test_upgrade_head_on_clean_database_creates_all_tables(tmp_path: Path) -> None:
    """Чистая база после `upgrade head`: служебная таблица Alembic и таблицы всех ревизий."""
    database_file = tmp_path / "clean" / "app.db"

    result = run_alembic(sqlite_url(database_file), "upgrade", "head")

    assert result.returncode == 0, result.stderr
    assert sqlite_tables(database_file) == TABLES_AT_HEAD


def test_downgrade_base_on_clean_database_succeeds(tmp_path: Path) -> None:
    database_file = tmp_path / "clean" / "app.db"
    url = sqlite_url(database_file)
    assert run_alembic(url, "upgrade", "head").returncode == 0

    result = run_alembic(url, "downgrade", "base")

    assert result.returncode == 0, result.stderr
    # Осталась только служебная таблица Alembic: откат снимает все ревизии.
    assert sqlite_tables(database_file) == ["alembic_version"]


# Колонки `users` после миграции: имя, тип, обязательность, значение по умолчанию.
# Значения по умолчанию в базе нет: метки времени задаёт приложение — осознанные, в UTC
# (`utc_now`); `CURRENT_TIMESTAMP` SQLite читался бы наивной датой.
USERS_COLUMNS = [
    ("id", "CHAR(32)", 1, None),
    ("telegram_id", "BIGINT", 1, None),
    ("name", "VARCHAR(255)", 1, None),
    ("created_at", "DATETIME", 1, None),
    ("updated_at", "DATETIME", 1, None),
]


def test_users_table_schema_matches_the_model(tmp_path: Path) -> None:
    """Первая ревизия создаёт таблицу, описанную моделью: колонки и типы (`pragma_table_info`),
    имена ограничений по соглашению `Base`; уникальность `telegram_id` держит сама база."""
    database_file = tmp_path / "schema" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0

    assert table_columns(database_file, "users") == USERS_COLUMNS
    dialect = sqlite.dialect()
    model_types = {
        column.name: column.type.compile(dialect=dialect) for column in User.__table__.columns
    }
    assert {name: kind for name, kind, _, _ in table_columns(database_file, "users")} == model_types

    definition = table_definition(database_file, "users")
    assert "CONSTRAINT pk_users PRIMARY KEY (id)" in definition
    assert "CONSTRAINT uq_users_telegram_id UNIQUE (telegram_id)" in definition
    assert unique_constraint_columns(database_file, "users") == {"telegram_id"}

    # В базу вставляется строка с явными метками времени: значения по умолчанию в базе нет.
    insert_user = (
        "INSERT INTO users (id, telegram_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
    moment = "2000-01-01 00:00:00.000000"
    with closing(sqlite3.connect(database_file)) as connection:
        connection.execute(insert_user, ("a" * 32, 1, "Иван", moment, moment))
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(insert_user, ("b" * 32, 1, "Пётр", moment, moment))


async def test_timestamps_of_migrated_table_are_read_as_aware_utc(tmp_path: Path) -> None:
    """Дата, записанная в таблицу миграции прямо SQL (без зоны — так её хранит SQLite),
    читается моделью как осознанное время UTC: миграция и модель согласованы."""
    database_file = tmp_path / "timestamps" / "app.db"
    url = sqlite_url(database_file)
    assert run_alembic(url, "upgrade", "head").returncode == 0
    with closing(sqlite3.connect(database_file)) as connection:
        connection.execute(
            "INSERT INTO users (id, telegram_id, name, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?)",
            ("a" * 32, 1, "Иван", "2000-01-01 06:30:00.000000", "2000-01-01 06:30:00.000000"),
        )
        connection.commit()

    database = Database(url)
    try:
        async with database.session_factory() as session:
            stored = await session.get(User, uuid.UUID("a" * 32))
    finally:
        await database.dispose()

    assert stored is not None
    assert stored.created_at == datetime(2000, 1, 1, 6, 30, tzinfo=UTC)
    assert stored.updated_at == datetime(2000, 1, 1, 6, 30, tzinfo=UTC)


def test_downgrade_base_removes_users_table(tmp_path: Path) -> None:
    """Откат первой ревизии удаляет `users`; повторное применение создаёт её снова."""
    database_file = tmp_path / "downgrade" / "app.db"
    url = sqlite_url(database_file)
    assert run_alembic(url, "upgrade", "head").returncode == 0
    assert sqlite_tables(database_file) == TABLES_AT_HEAD

    reverted = run_alembic(url, "downgrade", "base")

    assert reverted.returncode == 0, reverted.stderr
    assert sqlite_tables(database_file) == ["alembic_version"]
    assert run_alembic(url, "upgrade", "head").returncode == 0
    assert sqlite_tables(database_file) == TABLES_AT_HEAD


# --- Таблица счетов: ревизия `create accounts` ---

# Колонки `accounts` после миграции: имя, тип, обязательность, значение по умолчанию.
# Значения по умолчанию в базе нет — как у `users`: метки времени задаёт приложение
# (осознанные, в UTC).
ACCOUNTS_COLUMNS = [
    ("id", "CHAR(32)", 1, None),
    ("name", "VARCHAR(100)", 1, None),
    ("owner_id", "CHAR(32)", 1, None),
    ("created_at", "DATETIME", 1, None),
    ("updated_at", "DATETIME", 1, None),
]

# Прямая запись в базу, минуя приложение: пользователь и счёт со всеми колонками.
USER_ID = "a" * 32
ACCOUNT_ID = "c" * 32
MOMENT = "2000-01-01 06:30:00.000000"
INSERT_USER = (
    "INSERT INTO users (id, telegram_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
)
INSERT_ACCOUNT = (
    "INSERT INTO accounts (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
)


def table_indexes(database_file: Path, table: str) -> set[str]:
    """Имена индексов таблицы — созданные миграцией и автоматические (первичный ключ)."""
    return {
        str(name)
        for (name,) in sqlite_rows(database_file, "SELECT name FROM pragma_index_list(?)", table)
    }


def foreign_keys(database_file: Path, table: str) -> list[tuple[str, str, str, str]]:
    """Внешние ключи таблицы (`pragma foreign_key_list`): родительская таблица,
    колонка → колонка родителя, действие при удалении родительской строки."""
    return [
        (str(parent), str(column), str(referenced), str(on_delete))
        for parent, column, referenced, on_delete in sqlite_rows(
            database_file,
            'SELECT "table", "from", "to", on_delete FROM pragma_foreign_key_list(?)',
            table,
        )
    ]


def test_accounts_table_schema_matches_the_model(tmp_path: Path) -> None:
    """Ревизия счетов создаёт таблицу, описанную моделью: колонки и типы (`pragma_table_info`),
    первичный ключ и внешний ключ по соглашению `Base`, каскад при удалении владельца
    (в определении таблицы и в `pragma foreign_key_list`), индекс по владельцу."""
    database_file = tmp_path / "accounts-schema" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0

    assert table_columns(database_file, "accounts") == ACCOUNTS_COLUMNS
    dialect = sqlite.dialect()
    model_types = {
        column.name: column.type.compile(dialect=dialect) for column in Account.__table__.columns
    }
    columns = table_columns(database_file, "accounts")
    assert {name: kind for name, kind, _, _ in columns} == model_types

    definition = table_definition(database_file, "accounts")
    assert "CONSTRAINT pk_accounts PRIMARY KEY (id)" in definition
    assert (
        "CONSTRAINT fk_accounts_owner_id_users FOREIGN KEY(owner_id) REFERENCES users (id) "
        "ON DELETE CASCADE"
    ) in definition
    assert foreign_keys(database_file, "accounts") == [("users", "owner_id", "id", "CASCADE")]
    # Индекс по владельцу — не единственный: первичный ключ не из `INTEGER` SQLite держит
    # собственным автоматическим индексом (`sqlite_autoindex_accounts_1`).
    assert "ix_accounts_owner_id" in table_indexes(database_file, "accounts")


def test_with_foreign_keys_enabled_orphan_is_rejected_and_user_delete_cascades(
    tmp_path: Path,
) -> None:
    """Сценарии «Пользователь удалён» и «Счёт без владельца» на прямом соединении с
    включёнными внешними ключами (так работает движок приложения): счёт-сирота
    отвергается, удаление пользователя удаляет его счета."""
    database_file = tmp_path / "cascade" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0
    account_count = "SELECT count(*) FROM accounts"

    with closing(sqlite3.connect(database_file)) as connection:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute(INSERT_USER, (USER_ID, 1, "Иван", MOMENT, MOMENT))

        with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY constraint failed"):
            connection.execute(INSERT_ACCOUNT, (ACCOUNT_ID, "Сирота", "f" * 32, MOMENT, MOMENT))
        assert connection.execute(account_count).fetchone() == (0,)

        connection.execute(INSERT_ACCOUNT, (ACCOUNT_ID, "Наличные", USER_ID, MOMENT, MOMENT))
        connection.execute(INSERT_ACCOUNT, ("d" * 32, "Карта", USER_ID, MOMENT, MOMENT))
        assert connection.execute(account_count).fetchone() == (2,)

        connection.execute("DELETE FROM users WHERE id = ?", (USER_ID,))
        assert connection.execute(account_count).fetchone() == (0,)


def test_without_foreign_keys_pragma_orphan_is_accepted_and_delete_does_not_cascade(
    tmp_path: Path,
) -> None:
    """Без `PRAGMA foreign_keys=ON` SQLite не контролирует внешние ключи (так работает
    прямое соединение и движок миграций): счёт-сирота принимается, а удаление
    пользователя счёт не удаляет — каскад зависит от прагмы, которую включает движок
    приложения на каждом соединении."""
    database_file = tmp_path / "no-pragma" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0
    account_count = "SELECT count(*) FROM accounts"

    with closing(sqlite3.connect(database_file)) as connection:
        assert connection.execute("PRAGMA foreign_keys").fetchone() == (0,)

        connection.execute(INSERT_ACCOUNT, (ACCOUNT_ID, "Сирота", USER_ID, MOMENT, MOMENT))
        connection.execute(INSERT_USER, (USER_ID, 1, "Иван", MOMENT, MOMENT))
        connection.execute(INSERT_ACCOUNT, ("d" * 32, "Карта", USER_ID, MOMENT, MOMENT))

        connection.execute("DELETE FROM users WHERE id = ?", (USER_ID,))
        assert connection.execute(account_count).fetchone() == (2,)


async def test_timestamps_of_migrated_accounts_are_read_as_aware_utc(tmp_path: Path) -> None:
    """Дата счёта, записанная прямо SQL (без зоны — так её хранит SQLite), читается
    моделью как осознанное время UTC: миграция счетов и модель согласованы."""
    database_file = tmp_path / "account-timestamps" / "app.db"
    url = sqlite_url(database_file)
    assert run_alembic(url, "upgrade", "head").returncode == 0
    with closing(sqlite3.connect(database_file)) as connection:
        connection.execute(INSERT_USER, (USER_ID, 1, "Иван", MOMENT, MOMENT))
        connection.execute(INSERT_ACCOUNT, (ACCOUNT_ID, "Наличные", USER_ID, MOMENT, MOMENT))
        connection.commit()

    database = Database(url)
    try:
        async with database.session_factory() as session:
            stored = await session.get(Account, uuid.UUID(ACCOUNT_ID))
    finally:
        await database.dispose()

    assert stored is not None
    assert stored.owner_id == uuid.UUID(USER_ID)
    assert stored.created_at == datetime(2000, 1, 1, 6, 30, tzinfo=UTC)
    assert stored.updated_at == datetime(2000, 1, 1, 6, 30, tzinfo=UTC)


def test_downgrade_previous_revisions_remove_their_tables(tmp_path: Path) -> None:
    """Откат последней ревизии (`downgrade -1`) удаляет только `telegram_login_requests`;
    следующий откат — ревизию операций, оставляя таблицы совместного доступа, счетов и
    пользователей; откат до ревизии счетов (`downgrade fb07b37c0154`) снимает ещё и
    таблицы совместного доступа; повторное применение возвращает все таблицы."""
    database_file = tmp_path / "operations-downgrade" / "app.db"
    url = sqlite_url(database_file)
    assert run_alembic(url, "upgrade", "head").returncode == 0
    assert sqlite_tables(database_file) == TABLES_AT_HEAD

    reverted = run_alembic(url, "downgrade", "-1")

    assert reverted.returncode == 0, reverted.stderr
    assert sqlite_tables(database_file) == [
        table for table in TABLES_AT_HEAD if table != "telegram_login_requests"
    ]

    reverted = run_alembic(url, "downgrade", "-1")

    assert reverted.returncode == 0, reverted.stderr
    assert sqlite_tables(database_file) == [
        table for table in TABLES_AT_HEAD if table not in ("operations", "telegram_login_requests")
    ]

    reverted = run_alembic(url, "downgrade", "fb07b37c0154")

    assert reverted.returncode == 0, reverted.stderr
    assert sqlite_tables(database_file) == ["accounts", "alembic_version", "users"]
    assert run_alembic(url, "upgrade", "head").returncode == 0
    assert sqlite_tables(database_file) == TABLES_AT_HEAD


# --- Таблицы совместного доступа: ревизия `create account sharing` ---

# Колонки таблиц после миграции: имя, тип, обязательность, значение по умолчанию.
# Значений по умолчанию в базе нет — метки времени задаёт приложение (осознанные, в UTC);
# `revoked_at` — `NULL`, пока приглашение не отозвано.
ACCOUNT_INVITES_COLUMNS = [
    ("id", "CHAR(32)", 1, None),
    ("account_id", "CHAR(32)", 1, None),
    ("token_hash", "VARCHAR(64)", 1, None),
    ("created_by", "CHAR(32)", 1, None),
    ("created_at", "DATETIME", 1, None),
    ("expires_at", "DATETIME", 1, None),
    ("revoked_at", "DATETIME", 0, None),
]
ACCOUNT_SHARES_COLUMNS = [
    ("account_id", "CHAR(32)", 1, None),
    ("user_id", "CHAR(32)", 1, None),
    ("created_at", "DATETIME", 1, None),
]

# Прямая запись в базу, минуя приложение: запись доступа и приглашение.
MEMBER_ID = "b" * 32
INSERT_SHARE = "INSERT INTO account_shares (account_id, user_id, created_at) VALUES (?, ?, ?)"
INSERT_INVITE = (
    "INSERT INTO account_invites "
    "(id, account_id, token_hash, created_by, created_at, expires_at, revoked_at) "
    "VALUES (?, ?, ?, ?, ?, ?, NULL)"
)


def test_sharing_tables_match_the_models(tmp_path: Path) -> None:
    """Ревизия совместного доступа создаёт обе таблицы, описанные моделями: колонки и
    типы (`pragma_table_info`), составной первичный ключ доступа, уникальность хеша
    токена, четыре внешних ключа с каскадом и индексы по счёту и по участнику."""
    database_file = tmp_path / "sharing-schema" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0
    dialect = sqlite.dialect()

    assert table_columns(database_file, "account_invites") == ACCOUNT_INVITES_COLUMNS
    assert table_columns(database_file, "account_shares") == ACCOUNT_SHARES_COLUMNS
    for table, model in (("account_invites", AccountInvite), ("account_shares", AccountShare)):
        model_types = {
            column.name: column.type.compile(dialect=dialect) for column in model.__table__.columns
        }
        assert {name: kind for name, kind, _, _ in table_columns(database_file, table)} == (
            model_types
        ), table

    invites = table_definition(database_file, "account_invites")
    assert "CONSTRAINT pk_account_invites PRIMARY KEY (id)" in invites
    assert "CONSTRAINT uq_account_invites_token_hash UNIQUE (token_hash)" in invites
    assert sorted(foreign_keys(database_file, "account_invites")) == [
        ("accounts", "account_id", "id", "CASCADE"),
        ("users", "created_by", "id", "CASCADE"),
    ]
    shares = table_definition(database_file, "account_shares")
    assert "CONSTRAINT pk_account_shares PRIMARY KEY (account_id, user_id)" in shares
    assert sorted(foreign_keys(database_file, "account_shares")) == [
        ("accounts", "account_id", "id", "CASCADE"),
        ("users", "user_id", "id", "CASCADE"),
    ]
    # Индексы есть среди прочих (автоматических — у первичного ключа и уникального
    # ограничения), но не утверждаются единственными.
    assert "ix_account_invites_account_id" in table_indexes(database_file, "account_invites")
    assert "ix_account_shares_user_id" in table_indexes(database_file, "account_shares")


def test_sharing_rows_without_account_are_rejected_and_account_delete_cascades(
    tmp_path: Path,
) -> None:
    """Сценарии «Доступ без счёта» и «Счёт удалён» на прямом соединении с включёнными
    внешними ключами (так работает движок приложения): запись доступа и приглашение со
    счётом, которого нет, отвергаются; повторный хеш токена отвергается уникальным
    ограничением; удаление счёта удаляет его приглашения и доступы, строки другого счёта
    на месте."""
    database_file = tmp_path / "sharing-cascade" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0
    other_account_id = "d" * 32
    counts = (
        "SELECT (SELECT count(*) FROM account_invites WHERE account_id = ?), "
        "(SELECT count(*) FROM account_shares WHERE account_id = ?)"
    )

    with closing(sqlite3.connect(database_file)) as connection:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute(INSERT_USER, (USER_ID, 1, "Иван", MOMENT, MOMENT))
        connection.execute(INSERT_USER, (MEMBER_ID, 2, "Пётр", MOMENT, MOMENT))

        with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY constraint failed"):
            connection.execute(INSERT_SHARE, (ACCOUNT_ID, MEMBER_ID, MOMENT))
        with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY constraint failed"):
            connection.execute(
                INSERT_INVITE, ("1" * 32, ACCOUNT_ID, "a" * 64, USER_ID, MOMENT, MOMENT)
            )
        assert connection.execute(counts, (ACCOUNT_ID, ACCOUNT_ID)).fetchone() == (0, 0)

        connection.execute(INSERT_ACCOUNT, (ACCOUNT_ID, "Наличные", USER_ID, MOMENT, MOMENT))
        connection.execute(INSERT_ACCOUNT, (other_account_id, "Карта", USER_ID, MOMENT, MOMENT))
        connection.execute(INSERT_SHARE, (ACCOUNT_ID, MEMBER_ID, MOMENT))
        connection.execute(INSERT_INVITE, ("1" * 32, ACCOUNT_ID, "a" * 64, USER_ID, MOMENT, MOMENT))
        with pytest.raises(sqlite3.IntegrityError, match="UNIQUE constraint failed"):
            connection.execute(
                INSERT_INVITE, ("2" * 32, ACCOUNT_ID, "a" * 64, USER_ID, MOMENT, MOMENT)
            )
        connection.execute(INSERT_SHARE, (other_account_id, MEMBER_ID, MOMENT))
        connection.execute(
            INSERT_INVITE, ("3" * 32, other_account_id, "b" * 64, USER_ID, MOMENT, MOMENT)
        )
        assert connection.execute(counts, (ACCOUNT_ID, ACCOUNT_ID)).fetchone() == (1, 1)

        connection.execute("DELETE FROM accounts WHERE id = ?", (ACCOUNT_ID,))

        assert connection.execute(counts, (ACCOUNT_ID, ACCOUNT_ID)).fetchone() == (0, 0)
        assert connection.execute(counts, (other_account_id, other_account_id)).fetchone() == (
            1,
            1,
        )


def test_without_foreign_keys_pragma_account_delete_keeps_sharing_rows(tmp_path: Path) -> None:
    """Без `PRAGMA foreign_keys=ON` (прямое соединение, движок миграций) каскад не
    работает: удаление счёта оставляет его приглашения и записи доступа — поэтому движок
    приложения включает прагму на каждом соединении."""
    database_file = tmp_path / "sharing-no-pragma" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0
    counts = "SELECT (SELECT count(*) FROM account_invites), (SELECT count(*) FROM account_shares)"

    with closing(sqlite3.connect(database_file)) as connection:
        assert connection.execute("PRAGMA foreign_keys").fetchone() == (0,)

        connection.execute(INSERT_ACCOUNT, (ACCOUNT_ID, "Наличные", USER_ID, MOMENT, MOMENT))
        connection.execute(INSERT_USER, (USER_ID, 1, "Иван", MOMENT, MOMENT))
        connection.execute(INSERT_USER, (MEMBER_ID, 2, "Пётр", MOMENT, MOMENT))
        connection.execute(INSERT_SHARE, (ACCOUNT_ID, MEMBER_ID, MOMENT))
        connection.execute(INSERT_INVITE, ("1" * 32, ACCOUNT_ID, "a" * 64, USER_ID, MOMENT, MOMENT))
        assert connection.execute(counts).fetchone() == (1, 1)

        connection.execute("DELETE FROM accounts WHERE id = ?", (ACCOUNT_ID,))

        assert connection.execute(counts).fetchone() == (1, 1)


async def test_timestamps_of_migrated_shares_are_read_as_aware_utc(tmp_path: Path) -> None:
    """Метка присоединения, записанная прямо SQL (без зоны — так её хранит SQLite),
    читается моделью как осознанное время UTC: миграция совместного доступа и модель
    согласованы."""
    database_file = tmp_path / "share-timestamps" / "app.db"
    url = sqlite_url(database_file)
    assert run_alembic(url, "upgrade", "head").returncode == 0
    with closing(sqlite3.connect(database_file)) as connection:
        connection.execute(INSERT_USER, (USER_ID, 1, "Иван", MOMENT, MOMENT))
        connection.execute(INSERT_ACCOUNT, (ACCOUNT_ID, "Наличные", USER_ID, MOMENT, MOMENT))
        connection.execute(INSERT_SHARE, (ACCOUNT_ID, USER_ID, MOMENT))
        connection.commit()

    database = Database(url)
    try:
        async with database.session_factory() as session:
            stored = await session.get(AccountShare, (uuid.UUID(ACCOUNT_ID), uuid.UUID(USER_ID)))
    finally:
        await database.dispose()

    assert stored is not None
    assert stored.created_at == datetime(2000, 1, 1, 6, 30, tzinfo=UTC)


# --- Таблица операций: ревизия `create operations` ---

# Колонки `operations` после миграции: имя, тип, обязательность, значение по умолчанию.
# Значений по умолчанию в базе нет — метки времени задаёт приложение (осознанные, в UTC);
# `description`, `date` (только у кандидата) и `created_by` (автор) допускают `NULL`.
OPERATIONS_COLUMNS = [
    ("id", "CHAR(32)", 1, None),
    ("account_id", "CHAR(32)", 1, None),
    ("amount_minor", "INTEGER", 1, None),
    ("type", "VARCHAR(7)", 1, None),
    ("description", "VARCHAR(255)", 0, None),
    ("date", "DATE", 0, None),
    ("op_group", "VARCHAR(9)", 1, None),
    ("created_by", "CHAR(32)", 0, None),
    ("created_at", "DATETIME", 1, None),
    ("updated_at", "DATETIME", 1, None),
]


def test_operations_table_matches_the_model(tmp_path: Path) -> None:
    """Ревизия операций создаёт таблицу, описанную моделью: колонки и типы
    (`pragma_table_info`), первичный ключ и четыре проверочных ограничения по соглашению
    `Base`, внешние ключи — каскад при удалении счёта и обнуление автора при удалении
    пользователя (в определении таблицы и в `pragma foreign_key_list`), составной индекс
    по счёту, дате и времени создания."""
    database_file = tmp_path / "operations-schema" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0
    dialect = sqlite.dialect()

    assert table_columns(database_file, "operations") == OPERATIONS_COLUMNS
    model_types = {
        column.name: column.type.compile(dialect=dialect) for column in Operation.__table__.columns
    }
    columns = table_columns(database_file, "operations")
    assert {name: kind for name, kind, _, _ in columns} == model_types

    definition = table_definition(database_file, "operations")
    assert "CONSTRAINT pk_operations PRIMARY KEY (id)" in definition
    for constraint in ("type", "op_group", "amount", "date"):
        assert f"CONSTRAINT ck_operations_{constraint} CHECK (" in definition, constraint
    assert (
        "CONSTRAINT fk_operations_account_id_accounts FOREIGN KEY(account_id) REFERENCES "
        "accounts (id) ON DELETE CASCADE"
    ) in definition
    assert (
        "CONSTRAINT fk_operations_created_by_users FOREIGN KEY(created_by) REFERENCES "
        "users (id) ON DELETE SET NULL"
    ) in definition
    assert sorted(foreign_keys(database_file, "operations")) == [
        ("accounts", "account_id", "id", "CASCADE"),
        ("users", "created_by", "id", "SET NULL"),
    ]
    # Индекс есть среди прочих (автоматического — у первичного ключа), но не утверждается
    # единственным.
    assert "ix_operations_account_id" in table_indexes(database_file, "operations")


# --- Таблица запросов на вход: ревизия `create telegram login requests` ---

# Колонки `telegram_login_requests` после миграции: имя, тип, обязательность, значение
# по умолчанию. Значений по умолчанию в базе нет — метки времени задаёт приложение
# (осознанные, в UTC); до подтверждения и потребления `approved_at`, `used_at`,
# `telegram_id` и `name` — `NULL`.
TELEGRAM_LOGIN_REQUESTS_COLUMNS = [
    ("id", "CHAR(32)", 1, None),
    ("token_hash", "VARCHAR(64)", 1, None),
    ("secret_hash", "VARCHAR(64)", 1, None),
    ("status", "VARCHAR(8)", 1, None),
    ("created_at", "DATETIME", 1, None),
    ("expires_at", "DATETIME", 1, None),
    ("approved_at", "DATETIME", 0, None),
    ("used_at", "DATETIME", 0, None),
    ("telegram_id", "BIGINT", 0, None),
    ("name", "VARCHAR(255)", 0, None),
]


def test_login_requests_table_matches_the_model(tmp_path: Path) -> None:
    """Ревизия запросов на вход создаёт таблицу, описанную моделью: колонки и типы
    (`pragma_table_info`), первичный ключ и уникальность хеша токена по соглашению `Base`,
    индекс по сроку действия и ни одного внешнего ключа (в определении таблицы и в
    `pragma foreign_key_list`)."""
    database_file = tmp_path / "login-requests-schema" / "app.db"
    assert run_alembic(sqlite_url(database_file), "upgrade", "head").returncode == 0
    dialect = sqlite.dialect()
    table = "telegram_login_requests"

    assert table_columns(database_file, table) == TELEGRAM_LOGIN_REQUESTS_COLUMNS
    model_types = {
        column.name: column.type.compile(dialect=dialect)
        for column in LoginRequest.__table__.columns
    }
    columns = table_columns(database_file, table)
    assert {name: kind for name, kind, _, _ in columns} == model_types

    definition = table_definition(database_file, table)
    assert "CONSTRAINT pk_telegram_login_requests PRIMARY KEY (id)" in definition
    assert "CONSTRAINT uq_telegram_login_requests_token_hash UNIQUE (token_hash)" in definition
    assert unique_constraint_columns(database_file, table) == {"token_hash"}
    assert " FOREIGN KEY" not in definition
    assert foreign_keys(database_file, table) == []
    # Индекс есть среди прочих (автоматических — у первичного ключа и уникального
    # ограничения), но не утверждается единственным.
    assert "ix_telegram_login_requests_expires_at" in table_indexes(database_file, table)


def test_alembic_ini_is_ascii_only() -> None:
    """Alembic читает ini в кодировке локали: при `LC_ALL=C` не-ASCII комментарий
    ломает любую команду."""
    assert (API_DIR / "alembic.ini").read_bytes().isascii()


def test_alembic_works_under_c_locale(tmp_path: Path) -> None:
    database_file = tmp_path / "c-locale" / "app.db"

    result = run_alembic(
        sqlite_url(database_file), "upgrade", "head", env={"LC_ALL": "C", "LANG": "C"}
    )

    assert result.returncode == 0, result.stderr
    assert sqlite_tables(database_file) == TABLES_AT_HEAD


def test_alembic_runs_from_repository_root(tmp_path: Path) -> None:
    """Пути в `alembic.ini` отсчитываются от самого файла, а не от текущего каталога."""
    database_file = tmp_path / "from-root" / "app.db"

    result = run_alembic(
        sqlite_url(database_file),
        "-c",
        str(API_DIR / "alembic.ini"),
        "upgrade",
        "head",
        cwd=REPO_DIR,
    )

    assert result.returncode == 0, result.stderr
    assert sqlite_tables(database_file) == TABLES_AT_HEAD


def test_migrations_create_database_for_owner_only(tmp_path: Path) -> None:
    """База, созданная миграциями, с самого начала доступна только владельцу
    (маска процесса в тестах — 022, как в обычной оболочке)."""
    database_file = tmp_path / "data" / "app.db"

    result = run_alembic(sqlite_url(database_file), "upgrade", "head")

    assert result.returncode == 0, result.stderr
    assert file_mode(database_file.parent) == PRIVATE_DIRECTORY_MODE
    assert file_mode(database_file) == 0o600


def test_autogenerated_revisions_apply_cleanly_and_alter_table_in_batch_mode(
    sandbox: Path, tmp_path: Path
) -> None:
    """Полный цикл разработчика: модель → автогенерация → применение; затем изменение
    модели → пакетная миграция (SQLite не умеет менять ограничения через ALTER) →
    применение и откат. Всё — во временном каталоге и временной базе."""
    database_file = tmp_path / "db" / "app.db"
    url = sqlite_url(database_file)
    repository_files = repository_alembic_files()

    # 1. Первая миграция по новой модели применима сразу после генерации. Вместе с
    #    однодневной моделью создаются и таблицы приложения (`users`, `accounts`,
    #    `account_invites`, `account_shares`, `operations`, `telegram_login_requests`):
    #    `env.py` импортирует модели приложения.
    write_model(sandbox, PROBE_MODEL_V1)
    created = run_with_model(sandbox, url, "revision", "--autogenerate", "-m", "create probe")
    assert created.returncode == 0, created.stderr
    (first,) = revision_files(sandbox)
    first_text = first.read_text(encoding="utf-8")
    assert "import sqlalchemy as sa" in first_text
    # Собственный тип меток времени записан базовым типом `sqlalchemy`: ревизия не зависит
    # от кода приложения и применима сама по себе.
    assert "UTCDateTime" not in first_text
    assert 'sa.Column("created_at", sa.DateTime(timezone=True), nullable=False)' in first_text

    applied = run_with_model(sandbox, url, "upgrade", "head")
    assert applied.returncode == 0, applied.stderr
    assert sqlite_tables(database_file) == [
        "account_invites",
        "account_shares",
        "accounts",
        "alembic_version",
        "operations",
        "probe",
        "telegram_login_requests",
        "users",
    ]
    assert table_columns(database_file, "probe") == PROBE_COLUMNS_V1
    # Имена ограничений — по единому соглашению `Base`: на них ссылаются следующие миграции.
    assert "CONSTRAINT pk_probe PRIMARY KEY (id)" in table_definition(database_file, "probe")

    # 2. Изменение модели: автогенерация выдаёт пакетную операцию, и она применяется.
    write_model(sandbox, PROBE_MODEL_V2)
    altered = run_with_model(sandbox, url, "revision", "--autogenerate", "-m", "alter probe")
    assert altered.returncode == 0, altered.stderr
    (second,) = [path for path in revision_files(sandbox) if path != first]
    second_text = second.read_text(encoding="utf-8")
    assert "with op.batch_alter_table" in second_text
    assert "create_unique_constraint" in second_text

    applied = run_with_model(sandbox, url, "upgrade", "head")
    assert applied.returncode == 0, applied.stderr
    assert table_columns(database_file, "probe") == [
        *PROBE_COLUMNS_V1,
        ("quantity", "INTEGER", 1, "'0'"),
    ]
    assert "CONSTRAINT uq_probe_name UNIQUE (name)" in table_definition(database_file, "probe")
    assert unique_constraint_columns(database_file, "probe") == {"name"}
    with closing(sqlite3.connect(database_file)) as connection:
        connection.execute("INSERT INTO probe (name, quantity) VALUES ('a', 1)")
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("INSERT INTO probe (name, quantity) VALUES ('a', 2)")

    # 3. Сгенерированный откат тоже рабочий: ограничение находится по имени.
    reverted = run_with_model(sandbox, url, "downgrade", "base")
    assert reverted.returncode == 0, reverted.stderr
    assert sqlite_tables(database_file) == ["alembic_version"]

    # 4. Офлайн-режим (--sql, без подключения к базе) остаётся рабочим. Пакетные
    #    операции в нём требуют `copy_from` — это отдельная документированная
    #    возможность Alembic, — поэтому SQL генерируется для первой ревизии.
    first_revision = first.stem.split("_", 1)[0]
    offline = run_with_model(sandbox, url, "upgrade", first_revision, "--sql")
    assert offline.returncode == 0, offline.stderr
    assert "CREATE TABLE probe" in offline.stdout

    # В репозитории не остаётся ни ревизий, ни других артефактов.
    assert repository_alembic_files() == repository_files


def test_autogeneration_on_migrated_database_produces_empty_revision(
    sandbox: Path, tmp_path: Path
) -> None:
    """Миграция и модель не разошлись: повторная автогенерация на базе, доведённой до `head`
    (в песочнице с копией настоящих ревизий), создаёт ровно один новый файл с пустыми
    `upgrade` и `downgrade`. Alembic всегда создаёт файл — поэтому критерий такой."""
    shutil.copytree(
        ALEMBIC_DIR / "versions",
        sandbox / "alembic" / "versions",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    database_file = tmp_path / "db" / "app.db"
    url = sqlite_url(database_file)
    existing = revision_files(sandbox)
    repository_files = repository_alembic_files()
    assert existing, "в репозитории должна быть хотя бы одна ревизия"

    upgraded = run_alembic(url, "upgrade", "head", cwd=sandbox)
    assert upgraded.returncode == 0, upgraded.stderr
    assert sqlite_tables(database_file) == TABLES_AT_HEAD

    generated = run_alembic(
        url, "revision", "--autogenerate", "-m", "check schema drift", cwd=sandbox
    )

    assert generated.returncode == 0, generated.stderr
    (new,) = [path for path in revision_files(sandbox) if path not in existing]
    assert migration_functions(new) == {"upgrade": ["Pass"], "downgrade": ["Pass"]}
    assert repository_alembic_files() == repository_files


def test_failed_batch_migration_is_rolled_back_completely_and_retry_succeeds(
    sandbox: Path, tmp_path: Path
) -> None:
    """Неудачная миграция не оставляет следов: DDL SQLite выполняется в транзакции.

    Пакетная операция успела пересоздать таблицу (`_alembic_tmp_items`), а следующий
    за ней оператор упал. Без транзакционного DDL временная таблица осталась бы в базе,
    и каждый следующий запуск падал бы на ней («table _alembic_tmp_items already exists»).
    """
    database_file = tmp_path / "db" / "app.db"
    url = sqlite_url(database_file)
    versions = sandbox / "alembic" / "versions"
    versions.mkdir()
    broken_batch = versions / "0002_alter_items.py"
    (versions / "0001_create_items.py").write_text(CREATE_ITEMS_REVISION, encoding="utf-8")
    broken_batch.write_text(BROKEN_BATCH_REVISION, encoding="utf-8")

    def upgrade_head() -> subprocess.CompletedProcess[str]:
        return run_alembic(url, "upgrade", "head", cwd=sandbox)

    def temporary_tables() -> list[str]:
        return [name for name in sqlite_tables(database_file) if name.startswith("_alembic_tmp_")]

    def assert_first_revision_is_untouched() -> None:
        assert temporary_tables() == []
        assert sqlite_tables(database_file) == ["alembic_version", "items"]
        assert sqlite_rows(database_file, "SELECT version_num FROM alembic_version") == [("0001",)]
        assert sqlite_rows(database_file, "SELECT id, name FROM items ORDER BY id") == [
            (1, "a"),
            (2, "b"),
        ]

    assert run_alembic(url, "upgrade", "0001", cwd=sandbox).returncode == 0

    failed = upgrade_head()

    assert failed.returncode != 0
    assert "no such table: no_such_table" in failed.stderr
    assert_first_revision_is_untouched()

    # Повтор с той же ошибкой падает на своём операторе, а не на остатках прошлой попытки.
    retried = upgrade_head()

    assert retried.returncode != 0
    assert "no such table: no_such_table" in retried.stderr
    assert "already exists" not in retried.stderr
    assert_first_revision_is_untouched()

    # С исправленной миграцией повтор завершается успешно, данные сохранены.
    broken_batch.write_text(BROKEN_BATCH_REVISION.replace(FAILING_STATEMENT, ""), encoding="utf-8")

    upgraded = upgrade_head()

    assert upgraded.returncode == 0, upgraded.stderr
    assert temporary_tables() == []
    assert sqlite_rows(database_file, "SELECT version_num FROM alembic_version") == [("0002",)]
    assert "CONSTRAINT uq_items_name UNIQUE (name)" in table_definition(database_file, "items")
    assert sqlite_rows(database_file, "SELECT id, name FROM items ORDER BY id") == [
        (1, "a"),
        (2, "b"),
    ]
