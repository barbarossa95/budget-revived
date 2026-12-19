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

# Таблицы чистой базы после `upgrade head`: служебная таблица Alembic и таблицы ревизий.
TABLES_AT_HEAD = ["alembic_version", "users"]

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


def test_upgrade_head_on_clean_database_creates_users_table(tmp_path: Path) -> None:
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
    #    однодневной моделью создаётся и `users`: `env.py` импортирует модели приложения.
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
    assert sqlite_tables(database_file) == ["alembic_version", "probe", "users"]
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
