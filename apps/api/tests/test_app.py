"""Тесты фабрики приложения."""

from typing import Any

import httpx
import pytest
from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute

from app import __version__
from app.api.router import API_PREFIX
from app.core import openapi as openapi_module
from app.core.openapi import generate_operation_id
from app.main import APP_TITLE, create_app
from tests.helpers import BASE_URL, make_test_settings

ALLOWED_ORIGIN = "http://localhost:5173"


def make_app(**overrides: Any) -> FastAPI:
    values: dict[str, Any] = {"cors_origins": [ALLOWED_ORIGIN], **overrides}
    return create_app(make_test_settings(**values))


async def get(app: FastAPI, path: str, headers: dict[str, str] | None = None) -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
        return await client.get(path, headers=headers)


async def test_docs_in_dev_respond_with_cors_header_for_allowed_origin() -> None:
    response = await get(make_app(app_env="dev"), f"{API_PREFIX}/docs", {"Origin": ALLOWED_ORIGIN})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert APP_TITLE in response.text
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN


async def test_docs_in_test_environment_are_enabled() -> None:
    response = await get(make_app(app_env="test"), f"{API_PREFIX}/docs")

    assert response.status_code == 200


async def test_docs_do_not_allow_unknown_origin() -> None:
    response = await get(
        make_app(app_env="dev"), f"{API_PREFIX}/docs", {"Origin": "http://evil.example"}
    )

    assert response.status_code == 200
    assert "access-control-allow-origin" not in response.headers


async def test_preflight_request_is_allowed_for_configured_origin() -> None:
    app = make_app(app_env="dev")
    headers = {
        "Origin": ALLOWED_ORIGIN,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
    }
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
        response = await client.options(f"{API_PREFIX}/health", headers=headers)

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
    assert response.headers["access-control-allow-headers"] == "authorization"


async def test_docs_and_openapi_are_disabled_in_prod() -> None:
    app = make_app(app_env="prod")

    for path in (f"{API_PREFIX}/docs", f"{API_PREFIX}/redoc", f"{API_PREFIX}/openapi.json"):
        response = await get(app, path, {"Origin": ALLOWED_ORIGIN})
        assert response.status_code == 404, path
        assert response.json() == {"detail": "Not Found"}


def test_openapi_schema_is_available_without_serving_it() -> None:
    """Экспорт контракта не зависит от окружения: схему можно получить и в prod."""
    schema = make_app(app_env="prod").openapi()

    assert schema["info"] == {"title": APP_TITLE, "version": __version__}


async def test_cors_uses_configured_origins() -> None:
    app = make_app(app_env="dev", cors_origins=["https://app.example"])

    response = await get(app, f"{API_PREFIX}/docs", {"Origin": "https://app.example"})
    assert response.headers["access-control-allow-origin"] == "https://app.example"

    response = await get(app, f"{API_PREFIX}/docs", {"Origin": ALLOWED_ORIGIN})
    assert "access-control-allow-origin" not in response.headers


async def _endpoint() -> None:
    return None


def make_route(path: str, method: str = "GET") -> APIRoute:
    return APIRoute(path, _endpoint, methods=[method])


@pytest.mark.parametrize(
    ("method", "path", "expected"),
    [
        ("GET", "/api/health", "getHealth"),
        ("POST", "/api/auth/telegram", "postAuthTelegram"),
        ("GET", "/api/accounts/{account_id}", "getAccountsByAccountId"),
        ("PATCH", "/api/accounts/{account_id}", "patchAccountsByAccountId"),
        ("DELETE", "/api/operations/{operation_id}", "deleteOperationsByOperationId"),
        ("POST", "/api/invites/{token}/join", "postInvitesByTokenJoin"),
    ],
)
def test_operation_id_is_derived_from_method_and_path(
    method: str, path: str, expected: str
) -> None:
    assert generate_operation_id(make_route(path, method)) == expected


def test_operation_id_does_not_depend_on_api_prefix(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(openapi_module, "API_PREFIX", "/api/v1")

    assert generate_operation_id(make_route("/api/v1/health")) == "getHealth"


def test_explicit_operation_id_is_kept() -> None:
    route = APIRoute("/api/health", _endpoint, methods=["GET"], operation_id="ping")

    assert generate_operation_id(route) == "ping"


def test_multi_method_route_requires_explicit_operation_id() -> None:
    route = APIRoute("/api/health", _endpoint, methods=["GET", "POST"])

    with pytest.raises(ValueError, match="operation_id"):
        generate_operation_id(route)


def app_with_probe_routes(paths: list[str]) -> FastAPI:
    app = make_app(app_env="test")
    router = APIRouter()
    for path in paths:
        router.add_api_route(path, _endpoint, methods=["GET"])
    app.include_router(router, prefix=API_PREFIX)
    return app


def operation_ids(app: FastAPI) -> dict[str, str]:
    schema = app.openapi()
    return {
        path: operation["operationId"]
        for path, operations in schema["paths"].items()
        for operation in operations.values()
    }


def test_adding_routes_keeps_existing_operation_ids() -> None:
    # `/health` уже занят настоящим маршрутом, поэтому проверяем на пробных путях.
    before = operation_ids(app_with_probe_routes(["/me", "/auth/dev"]))
    after = operation_ids(
        app_with_probe_routes(["/me", "/auth/dev", "/accounts", "/accounts/{account_id}"])
    )

    assert before == {
        "/api/health": "getHealth",
        "/api/me": "getMe",
        "/api/auth/dev": "getAuthDev",
    }
    assert after == before | {
        "/api/accounts": "getAccounts",
        "/api/accounts/{account_id}": "getAccountsByAccountId",
    }
    assert len(set(after.values())) == len(after)
