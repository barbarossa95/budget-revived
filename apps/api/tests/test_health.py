"""Тесты `GET /api/health` — сценарии из specs/service-health/spec.md."""

import logging
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.exc import OperationalError

from app.core.db import get_session
from app.main import create_app
from tests.helpers import BASE_URL, make_test_settings, running, sqlite_url

HEALTH_PATH = "/api/health"
HEALTHY_BODY = {"status": "ok", "database": "ok"}
DEGRADED_BODY = {"status": "degraded", "database": "unavailable"}


class FailingSession:
    """Заглушка сессии, имитирующая ошибку при обращении к базе."""

    def __init__(self, error: Exception) -> None:
        self._error = error

    async def execute(self, *args: Any, **kwargs: Any) -> Any:
        raise self._error


def app_with_failing_database(error: Exception) -> FastAPI:
    app = create_app(make_test_settings())

    async def failing_session() -> AsyncIterator[FailingSession]:
        yield FailingSession(error)

    app.dependency_overrides[get_session] = failing_session
    return app


def app_with_unreachable_database(parent: Path) -> FastAPI:
    """База по пути, который невозможно открыть: вместо каталога лежит файл."""
    blocker = parent / "not-a-directory"
    blocker.write_text("", encoding="utf-8")
    return create_app(
        make_test_settings(database_url=sqlite_url(blocker / "secret-token" / "app.db"))
    )


async def get_health(app: FastAPI) -> httpx.Response:
    async with running(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
            return await client.get(HEALTH_PATH)


async def test_healthy_service_and_database(client: httpx.AsyncClient) -> None:
    """Сценарий «Сервис и база данных доступны»."""
    response = await client.get(HEALTH_PATH)

    assert response.status_code == 200
    assert response.json() == HEALTHY_BODY


async def test_health_needs_no_authentication(client: httpx.AsyncClient) -> None:
    response = await client.get(HEALTH_PATH)

    assert "www-authenticate" not in response.headers
    assert response.status_code == 200


@pytest.mark.parametrize(
    "error",
    [
        OSError("disk I/O error"),
        OperationalError("SELECT 1", {}, Exception("database is locked")),
    ],
    ids=["os-error", "sqlalchemy-error"],
)
async def test_database_error_reports_degraded(error: Exception) -> None:
    """Сценарий «База данных недоступна»: обращение к базе завершается ошибкой."""
    response = await get_health(app_with_failing_database(error))

    assert response.status_code == 503
    assert response.json() == DEGRADED_BODY


async def get_health_repeatedly(app: FastAPI, times: int) -> list[httpx.Response]:
    """Несколько запросов к одному запущенному приложению — как периодическая проверка."""
    async with running(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
            return [await client.get(HEALTH_PATH) for _ in range(times)]


async def test_unreachable_database_reports_degraded_without_flooding_the_log(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Настоящая ошибка соединения с файловой базой, а не заглушка.

    Пока база лежит, проверка здоровья приходит регулярно: в журнал — по одной строке
    на запрос с классом и сообщением ошибки, без трейсбейса.
    """
    app = app_with_unreachable_database(tmp_path)
    with caplog.at_level(logging.ERROR, logger="app.api.health"):
        responses = await get_health_repeatedly(app, times=3)

    assert [response.status_code for response in responses] == [503, 503, 503]
    assert responses[0].json() == DEGRADED_BODY
    errors = [record for record in caplog.records if record.name == "app.api.health"]
    assert len(errors) == 3
    assert all(record.levelno == logging.ERROR and record.exc_info is None for record in errors)
    health_log = rendered(caplog, errors)
    assert len(health_log.splitlines()) == 3
    assert "Traceback" not in health_log
    # Причина видна в журнале, хотя не попала в ответ.
    assert "OperationalError" in errors[0].getMessage()
    assert "unable to open database file" in errors[0].getMessage()


async def test_unreachable_database_details_are_logged_at_debug_level(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    app = app_with_unreachable_database(tmp_path)
    with caplog.at_level(logging.DEBUG, logger="app.api.health"):
        await get_health(app)

    details = [
        record
        for record in caplog.records
        if record.name == "app.api.health" and record.exc_info is not None
    ]
    assert len(details) == 1
    assert details[0].levelno == logging.DEBUG
    exc_info = details[0].exc_info
    assert isinstance(exc_info, tuple)
    assert type(exc_info[1]).__name__ == "OperationalError"
    assert "Traceback" in rendered(caplog, details)


def rendered(caplog: pytest.LogCaptureFixture, records: list[logging.LogRecord]) -> str:
    """Записи журнала в том виде, в каком их выводит обработчик, — вместе с трейсбеками."""
    return "".join(f"{caplog.handler.format(record)}\n" for record in records)


async def test_degraded_response_hides_internal_details(tmp_path: Path) -> None:
    """Сценарий «Ответ не содержит внутренних сведений»."""
    response = await get_health(app_with_unreachable_database(tmp_path))

    assert response.status_code == 503
    assert response.json() == DEGRADED_BODY
    assert set(response.json()) == {"status", "database"}

    body = response.text.lower()
    for internal_detail in (
        "sqlite",
        "secret-token",
        "not-a-directory",
        str(tmp_path),
        "unable to open",
        "operationalerror",
    ):
        assert internal_detail not in body


def test_health_documents_both_response_forms() -> None:
    """Проверяются только модели здоровья: в контракте есть и другие модели (аутентификация),
    и равенство всего набора схем закрепляло бы состав контракта за тестом одного маршрута."""
    schema = create_app(make_test_settings()).openapi()
    operation = schema["paths"][HEALTH_PATH]["get"]

    assert operation["operationId"] == "getHealth"
    assert set(operation["responses"]) == {"200", "503"}
    assert operation["responses"]["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/HealthResponse"
    }
    assert operation["responses"]["503"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/HealthDegradedResponse"
    }
    schemas = schema["components"]["schemas"]
    for name, status, database in (
        ("HealthResponse", "ok", "ok"),
        ("HealthDegradedResponse", "degraded", "unavailable"),
    ):
        properties = schemas[name]["properties"]
        assert {field: prop["const"] for field, prop in properties.items()} == {
            "status": status,
            "database": database,
        }
        assert schemas[name]["required"] == ["status", "database"]
