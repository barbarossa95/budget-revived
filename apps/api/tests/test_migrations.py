"""Тесты конвейера миграций Alembic."""

from pathlib import Path

from tests.helpers import run_alembic, sqlite_tables, sqlite_url


def test_upgrade_head_on_clean_database_creates_only_alembic_table(tmp_path: Path) -> None:
    database_file = tmp_path / "clean" / "app.db"

    result = run_alembic(sqlite_url(database_file), "upgrade", "head")

    assert result.returncode == 0, result.stderr
    assert sqlite_tables(database_file) == ["alembic_version"]


def test_downgrade_base_on_clean_database_succeeds(tmp_path: Path) -> None:
    url = sqlite_url(tmp_path / "clean" / "app.db")
    assert run_alembic(url, "upgrade", "head").returncode == 0

    result = run_alembic(url, "downgrade", "base")

    assert result.returncode == 0, result.stderr
