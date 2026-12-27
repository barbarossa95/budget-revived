"""Тесты фабрики приложения."""

import logging
from typing import Any, cast

import httpx
import pytest
from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute
from starlette.middleware.cors import CORSMiddleware

from app import __version__
from app.api.router import API_PREFIX
from app.core import openapi as openapi_module
from app.core.openapi import generate_operation_id
from app.main import APP_TITLE, INTERNAL_SERVER_ERROR_DETAIL, create_app
from tests.helpers import BASE_URL, make_test_settings

ALLOWED_ORIGIN = "http://localhost:5173"
PROD_ORIGIN = "https://app.example"


def make_app(**overrides: Any) -> FastAPI:
    values: dict[str, Any] = {"cors_origins": [ALLOWED_ORIGIN], **overrides}
    return create_app(make_test_settings(**values))


async def get(app: FastAPI, path: str, headers: dict[str, str] | None = None) -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
        return await client.get(path, headers=headers)


async def preflight(app: FastAPI, origin: str) -> httpx.Response:
    """Предварительный CORS-запрос к `GET /api/health` от заданного источника."""
    headers = {
        "Origin": origin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
    }
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
        return await client.options(f"{API_PREFIX}/health", headers=headers)


async def get_as_server(app: FastAPI, path: str) -> httpx.Response:
    """Запрос, который видит клиент реального сервера: исключение не пробрасывается в тест."""
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
        return await client.get(path)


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
    response = await preflight(make_app(app_env="dev"), ALLOWED_ORIGIN)

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
    assert response.headers["access-control-allow-headers"] == "authorization"


async def test_preflight_from_disallowed_origin_gets_no_cors_headers() -> None:
    response = await preflight(make_app(app_env="dev"), "http://evil.example")

    # Без `access-control-allow-origin` браузер отклоняет ответ, какие бы ещё
    # заголовки CORS ни прислал Starlette.
    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers


async def test_preflight_in_prod_is_allowed_for_explicit_origin() -> None:
    app = make_app(app_env="prod", cors_origins=[PROD_ORIGIN])

    response = await preflight(app, PROD_ORIGIN)

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == PROD_ORIGIN


async def test_preflight_is_refused_for_origin_outside_explicit_list() -> None:
    app = make_app(app_env="prod", cors_origins=[PROD_ORIGIN])

    response = await preflight(app, ALLOWED_ORIGIN)

    assert "access-control-allow-origin" not in response.headers


def app_with_failing_route() -> FastAPI:
    """Приложение с маршрутом, который падает необработанным исключением."""
    app = make_app(app_env="test")

    @app.get(f"{API_PREFIX}/boom")
    async def boom() -> dict[str, str]:
        raise RuntimeError("secret-token: внутренние сведения о сбое")

    return app


async def test_unhandled_exception_returns_json_500_without_internal_details(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.ERROR, logger="app.main"):
        response = await get_as_server(app_with_failing_route(), f"{API_PREFIX}/boom")

    assert response.status_code == 500
    assert response.headers["content-type"] == "application/json"
    assert response.json() == {"detail": INTERNAL_SERVER_ERROR_DETAIL}
    for internal_detail in ("secret-token", "RuntimeError", "внутренние сведения", "Traceback"):
        assert internal_detail not in response.text

    # Причина сбоя остаётся в журнале одной строкой.
    messages = [record.getMessage() for record in caplog.records if record.levelno == logging.ERROR]
    assert any("RuntimeError" in message and "secret-token" in message for message in messages)


async def test_unknown_route_keeps_default_json_error() -> None:
    """Обработчик не перекрывает штатные ошибки FastAPI (404 и другие)."""
    response = await get_as_server(make_app(), f"{API_PREFIX}/missing")

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


def cors_origins_of(app: FastAPI) -> list[str]:
    """Список источников, с которым middleware CORS добавлен в приложение."""
    (middleware,) = [item for item in app.user_middleware if item.cls is CORSMiddleware]
    return cast("list[str]", middleware.kwargs["allow_origins"])


@pytest.mark.parametrize(
    ("app_env", "cors_origins", "expected"),
    [
        ("dev", None, [ALLOWED_ORIGIN]),
        ("test", None, [ALLOWED_ORIGIN]),
        ("dev", [PROD_ORIGIN], [PROD_ORIGIN]),
        ("prod", [PROD_ORIGIN], [PROD_ORIGIN]),
        ("prod", [], []),
        # В prod без CORS_ORIGINS сервис не запускается (см. tests/test_serving.py);
        # собранное приложение при этом закрыто для всех источников.
        ("prod", None, []),
    ],
)
def test_middleware_only_receives_explicit_or_dev_origins(
    app_env: str, cors_origins: list[str] | None, expected: list[str]
) -> None:
    """Ни при какой настройке в middleware не попадает `*` или пустое значение вместо списка."""
    app = create_app(make_test_settings(app_env=app_env, cors_origins=cors_origins))

    assert cors_origins_of(app) == expected


async def test_configured_origin_matches_browser_origin_regardless_of_letter_case() -> None:
    """Источник, записанный с заглавными буквами (`http://LocalHost:5173`), совпадает
    с тем, что присылает браузер (`http://localhost:5173`)."""
    app = make_app(cors_origins=["HTTP://LocalHost:5173", "https://App.Example"])

    for origin in (ALLOWED_ORIGIN, "https://app.example"):
        response = await get(app, f"{API_PREFIX}/docs", {"Origin": origin})
        assert response.headers["access-control-allow-origin"] == origin, origin
        assert (await preflight(app, origin)).headers["access-control-allow-origin"] == origin


async def test_unset_origins_in_dev_allow_only_vite_default() -> None:
    app = create_app(make_test_settings(cors_origins=None))

    allowed = await preflight(app, ALLOWED_ORIGIN)
    refused = await preflight(app, "http://evil.example")

    assert allowed.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
    assert "access-control-allow-origin" not in refused.headers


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
        ("POST", "/api/auth/telegram/poll", "postAuthTelegramPoll"),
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


def operation_ids(app: FastAPI) -> dict[tuple[str, str], str]:
    """`operationId` по паре «путь + метод»: у одного пути может быть несколько операций
    (`PATCH` и `DELETE /api/accounts/{account_id}`), ключ по одному пути их затирал бы."""
    schema = app.openapi()
    return {
        (path, method): operation["operationId"]
        for path, operations in schema["paths"].items()
        for method, operation in operations.items()
    }


def test_adding_routes_keeps_existing_operation_ids() -> None:
    # Все настоящие пути уже заняты (`/health`, `/me`, `/auth/dev`, `/accounts` и другие),
    # поэтому проверяем на свободных пробных путях.
    before = operation_ids(app_with_probe_routes(["/probes/a", "/probes/b"]))
    after = operation_ids(
        app_with_probe_routes(["/probes/a", "/probes/b", "/probes/list", "/probes/{probe_id}"])
    )

    assert before == {
        ("/api/health", "get"): "getHealth",
        ("/api/auth/telegram", "post"): "postAuthTelegram",
        ("/api/auth/telegram/poll", "post"): "postAuthTelegramPoll",
        ("/api/auth/dev", "post"): "postAuthDev",
        ("/api/me", "get"): "getMe",
        ("/api/accounts", "get"): "getAccounts",
        ("/api/accounts", "post"): "postAccounts",
        ("/api/accounts/{account_id}", "patch"): "patchAccountsByAccountId",
        ("/api/accounts/{account_id}", "delete"): "deleteAccountsByAccountId",
        ("/api/accounts/{account_id}/invites", "post"): "postAccountsByAccountIdInvites",
        ("/api/accounts/{account_id}/invites", "get"): "getAccountsByAccountIdInvites",
        ("/api/accounts/{account_id}/invites/{invite_id}", "delete"): (
            "deleteAccountsByAccountIdInvitesByInviteId"
        ),
        ("/api/accounts/{account_id}/members", "get"): "getAccountsByAccountIdMembers",
        ("/api/accounts/{account_id}/members/{user_id}", "delete"): (
            "deleteAccountsByAccountIdMembersByUserId"
        ),
        ("/api/invites/join", "post"): "postInvitesJoin",
        ("/api/accounts/{account_id}/operations", "get"): "getAccountsByAccountIdOperations",
        ("/api/accounts/{account_id}/operations", "post"): "postAccountsByAccountIdOperations",
        ("/api/accounts/{account_id}/balances", "get"): "getAccountsByAccountIdBalances",
        ("/api/operations/{operation_id}", "patch"): "patchOperationsByOperationId",
        ("/api/operations/{operation_id}", "delete"): "deleteOperationsByOperationId",
        ("/api/operations/{operation_id}/transition", "post"): (
            "postOperationsByOperationIdTransition"
        ),
        ("/api/probes/a", "get"): "getProbesA",
        ("/api/probes/b", "get"): "getProbesB",
    }
    assert after == before | {
        ("/api/probes/list", "get"): "getProbesList",
        ("/api/probes/{probe_id}", "get"): "getProbesByProbeId",
    }
    assert len(set(after.values())) == len(after)


def test_authentication_routes_are_registered_in_login_order() -> None:
    """Порядок маршрутов входа задаёт порядок операций в контракте: создание запроса,
    получение токена по запросу, заглушка разработки, `/api/me`."""
    schema = make_app(app_env="test").openapi()

    auth_operations = [
        (path, method)
        for path, path_item in schema["paths"].items()
        for method in path_item
        if path.startswith("/api/auth") or path == "/api/me"
    ]
    assert auth_operations == [
        ("/api/auth/telegram", "post"),
        ("/api/auth/telegram/poll", "post"),
        ("/api/auth/dev", "post"),
        ("/api/me", "get"),
    ]
