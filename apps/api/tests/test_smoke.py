"""Smoke-тесты инфраструктуры: приложение поднимается, база доступна, клиент работает."""

from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.engine import make_url

from app.main import APP_TITLE
from tests.helpers import API_DIR, app_session, running, sqlite_tables


async def test_select_one_through_app_session(app: FastAPI) -> None:
    async with running(app), app_session(app) as session:
        assert (await session.execute(text("SELECT 1"))).scalar_one() == 1


def test_session_database_is_temporary_file_with_migrations_applied(
    database_url: str, tmp_path_factory: pytest.TempPathFactory
) -> None:
    database_path = make_url(database_url).database
    assert database_path is not None
    database_file = Path(database_path)

    assert database_file.is_file()
    assert database_file.is_relative_to(tmp_path_factory.getbasetemp())
    assert not database_file.is_relative_to(API_DIR)
    # Схема тестовой базы создаётся миграциями: служебная таблица Alembic и таблицы
    # реальных ревизий (`users`, `accounts`, `account_invites`, `account_shares`,
    # `operations`, `telegram_login_requests`).
    assert sqlite_tables(database_file) == [
        "account_invites",
        "account_shares",
        "accounts",
        "alembic_version",
        "operations",
        "telegram_login_requests",
        "users",
    ]


async def test_client_serves_app_with_started_lifespan(client: httpx.AsyncClient) -> None:
    response = await client.get("/api/openapi.json")

    assert response.status_code == 200
    assert response.json()["info"]["title"] == APP_TITLE
