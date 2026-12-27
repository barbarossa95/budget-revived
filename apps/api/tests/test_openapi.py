"""Тесты контракта OpenAPI: детерминированность, `operationId`, экспорт и проверка."""

import json
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Literal

import pytest
from fastapi import APIRouter, FastAPI
from pydantic import BaseModel

from app import __version__, cli
from app.api.auth import LOGIN_REQUEST_GONE_DETAIL, LOGIN_UNAVAILABLE_DETAIL
from app.api.deps import (
    ACCOUNT_NOT_FOUND_DESCRIPTION,
    OWNER_ONLY_DESCRIPTION,
    UNAUTHORIZED_DETAIL,
)
from app.api.router import API_PREFIX
from app.core import openapi as openapi_module
from app.core.openapi import (
    DIFF_LINE_LIMIT,
    OPENAPI_FILE,
    operation_ids,
    serialize_openapi,
)
from app.core.openapi import check_openapi as check_contract
from app.core.openapi import export_openapi as export_contract
from app.core.request_limits import REQUEST_TOO_LARGE_DETAIL
from app.core.security import MAX_TELEGRAM_ID
from app.core.tokens import TOKEN_PATTERN
from app.main import APP_TITLE, create_app
from app.schemas.operations import AMOUNT_PATTERN, BALANCE_PATTERN
from tests.helpers import child_environment, make_test_settings


def export_to(path: Path) -> str:
    return export_contract(create_app(), path)


def test_repeated_serialization_is_identical() -> None:
    first = serialize_openapi(create_app())
    second = serialize_openapi(create_app())

    assert first == second


def test_serialization_is_sorted_indented_and_newline_terminated() -> None:
    text = serialize_openapi(create_app())

    assert list(json.loads(text)) == sorted(json.loads(text))
    assert text.endswith("}\n")
    assert not text.endswith("\n\n")
    assert "\r" not in text
    assert json.dumps(json.loads(text), sort_keys=True, indent=2, ensure_ascii=False) + "\n" == text


def test_serialization_keeps_non_ascii_text_readable() -> None:
    text = serialize_openapi(create_app())

    assert "\\u" not in text
    assert "Проверка здоровья" in text


def test_contract_contains_health_operation_with_operation_id() -> None:
    text = serialize_openapi(create_app())
    schema = json.loads(text)

    assert schema["info"] == {"title": APP_TITLE, "version": __version__}
    assert schema["paths"]["/api/health"]["get"]["operationId"] == "getHealth"
    assert '"/api/health"' in text


def test_all_operation_ids_are_unique() -> None:
    """Идентификаторы в порядке регистрации маршрутов; каждый уникален."""
    identifiers = operation_ids(create_app().openapi())

    assert identifiers == [
        "getHealth",
        "postAuthTelegram",
        "postAuthTelegramPoll",
        "postAuthDev",
        "getMe",
        "getAccounts",
        "postAccounts",
        "patchAccountsByAccountId",
        "deleteAccountsByAccountId",
        "postAccountsByAccountIdInvites",
        "getAccountsByAccountIdInvites",
        "deleteAccountsByAccountIdInvitesByInviteId",
        "getAccountsByAccountIdMembers",
        "deleteAccountsByAccountIdMembersByUserId",
        "postInvitesJoin",
        "getAccountsByAccountIdOperations",
        "postAccountsByAccountIdOperations",
        "getAccountsByAccountIdBalances",
        "patchOperationsByOperationId",
        "deleteOperationsByOperationId",
        "postOperationsByOperationIdTransition",
    ]
    assert len(set(identifiers)) == len(identifiers)


def test_duplicate_operation_ids_are_rejected() -> None:
    app = create_app(make_test_settings())
    duplicate = APIRouter()

    @duplicate.get("/health", operation_id="getHealth")
    async def second_health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(duplicate, prefix="/duplicate")

    with (
        pytest.warns(UserWarning, match="Duplicate Operation ID"),
        pytest.raises(ValueError, match="getHealth"),
    ):
        serialize_openapi(app)


def test_export_writes_exactly_the_serialized_text(tmp_path: Path) -> None:
    path = tmp_path / "openapi.json"

    written = export_to(path)

    assert path.read_bytes() == written.encode("utf-8")
    assert path.read_text(encoding="utf-8") == serialize_openapi(create_app())


def test_repeated_export_does_not_change_file(tmp_path: Path) -> None:
    path = tmp_path / "openapi.json"
    export_to(path)
    before = path.read_bytes()

    export_to(path)

    assert path.read_bytes() == before


def test_export_is_independent_of_environment(tmp_path: Path) -> None:
    """Настройки окружения не должны попадать в контракт (схема доступна и в prod)."""
    dev_file, prod_file = tmp_path / "dev.json", tmp_path / "prod.json"

    dev = export_contract(create_app(make_test_settings(app_env="dev")), dev_file)
    prod = export_contract(create_app(make_test_settings(app_env="prod")), prod_file)

    assert dev == prod
    assert dev_file.read_bytes() == prod_file.read_bytes()


def test_cli_export_writes_contract_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "openapi.json"
    monkeypatch.setattr(openapi_module, "OPENAPI_FILE", path)

    exit_code = cli.export_openapi()

    assert exit_code == 0
    assert path.read_text(encoding="utf-8") == serialize_openapi(create_app())
    assert str(path) in capsys.readouterr().out


def test_default_contract_path_is_next_to_the_application() -> None:
    assert OPENAPI_FILE.name == "openapi.json"
    assert OPENAPI_FILE.parent.name == "api"
    assert (OPENAPI_FILE.parent / "app" / "main.py").is_file()


def diff_lines(report: str, prefix: str) -> list[str]:
    return [line for line in report.splitlines() if line.startswith(prefix)]


def test_check_passes_when_file_matches_code(tmp_path: Path) -> None:
    path = tmp_path / "openapi.json"
    export_to(path)

    result = check_contract(create_app(), path)

    assert result.is_up_to_date is True
    assert result.report == ""


def test_check_fails_for_hand_edited_file(tmp_path: Path) -> None:
    path = tmp_path / "openapi.json"
    export_to(path)
    path.write_text(path.read_text(encoding="utf-8").replace('"ok"', '"OK"'), encoding="utf-8")

    result = check_contract(create_app(), path)

    assert result.is_up_to_date is False
    assert any('"OK"' in line for line in diff_lines(result.report, "-"))
    assert any('"ok"' in line for line in diff_lines(result.report, "+"))
    assert "openapi.json (в репозитории)" in result.report
    assert "openapi.json (из кода)" in result.report


def test_check_fails_when_file_is_missing(tmp_path: Path) -> None:
    result = check_contract(create_app(), tmp_path / "openapi.json")

    assert result.is_up_to_date is False
    assert "не найден" in result.report


def test_check_detects_endpoint_added_without_export(tmp_path: Path) -> None:
    """Сценарий «Эндпоинт изменён без экспорта»: добавленный маршрут виден в diff как
    добавленная строка. Путь берётся свободный (`/probes/late`): для настоящего маршрута
    (`GET /api/me`) его строка была бы общим контекстом, а не добавленной строкой."""
    path = tmp_path / "openapi.json"
    export_to(path)
    changed = create_app(make_test_settings())
    extra = APIRouter()

    @extra.get("/probes/late")
    async def added_late() -> dict[str, str]:
        return {"name": "Имя"}

    changed.include_router(extra, prefix=API_PREFIX)

    result = check_contract(changed, path)

    assert result.is_up_to_date is False
    assert any('"/api/probes/late"' in line for line in diff_lines(result.report, "+"))


def test_check_detects_formatting_drift(tmp_path: Path) -> None:
    path = tmp_path / "openapi.json"
    export_to(path)
    reformatted = json.dumps(json.loads(path.read_text(encoding="utf-8")), sort_keys=True, indent=4)
    path.write_text(reformatted + "\n", encoding="utf-8")

    assert check_contract(create_app(), path).is_up_to_date is False


def test_diff_is_kept_short_for_large_changes(tmp_path: Path) -> None:
    path = tmp_path / "openapi.json"
    path.write_text("{}\n", encoding="utf-8")

    report = check_contract(create_app(), path).report

    lines = report.splitlines()
    assert len(lines) == DIFF_LINE_LIMIT + 1
    assert lines[-1] == f"… (diff обрезан до {DIFF_LINE_LIMIT} строк)"


def test_cli_check_passes_for_actual_contract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "openapi.json"
    export_to(path)
    monkeypatch.setattr(openapi_module, "OPENAPI_FILE", path)

    assert cli.check_openapi() == 0
    assert "актуален" in capsys.readouterr().out


def test_cli_check_fails_with_export_hint_for_hand_edited_contract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "openapi.json"
    export_to(path)
    path.write_text(path.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    monkeypatch.setattr(openapi_module, "OPENAPI_FILE", path)

    assert cli.check_openapi() == 1

    stderr = capsys.readouterr().err
    assert "pnpm openapi:export" in stderr
    assert str(path) in stderr
    assert "Контракт API актуален" not in stderr


def test_committed_contract_is_byte_identical_to_the_generated_one() -> None:
    """Сценарий «Файл актуален»: файл в репозитории — побайтно тот же текст, что
    генерирует код приложения, поэтому клиент фронтенда строится из настоящего контракта."""
    result = check_contract(create_app(), OPENAPI_FILE)

    assert result.is_up_to_date, result.report
    assert OPENAPI_FILE.read_bytes() == serialize_openapi(create_app()).encode("utf-8")


# --- Контракт аутентификации: сценарии требования «Контракт содержит операции аутентификации» ---

# Путь → (метод, operationId, схема тела запроса или `None`, схема ответа 200).
AUTH_OPERATIONS: dict[str, tuple[str, str, str | None, str]] = {
    "/api/auth/telegram": ("post", "postAuthTelegram", None, "LoginRequestResponse"),
    "/api/auth/telegram/poll": (
        "post",
        "postAuthTelegramPoll",
        "LoginPollRequest",
        "TokenResponse",
    ),
    "/api/auth/dev": ("post", "postAuthDev", "DevLoginRequest", "TokenResponse"),
    "/api/me": ("get", "getMe", None, "UserResponse"),
}
ERROR_SCHEMA = {"$ref": "#/components/schemas/ErrorResponse"}
STUB_DISABLED_DESCRIPTION = (
    "Заглушка выключена: включена только при APP_ENV=dev и DEV_AUTH_ENABLED=true"
)
# «operationId → точный набор кодов ответов» операций входа через Telegram.
LOGIN_RESPONSE_CODES = {
    "postAuthTelegram": {"200", "413", "503"},
    "postAuthTelegramPoll": {"200", "202", "410", "413", "422"},
}

# Операция `GET /api/health` в том виде, в каком она вошла в контракт (`bootstrap-be`):
# новые маршруты её не меняют.
HEALTH_PATH_ITEM_BEFORE_AUTH: dict[str, Any] = {
    "get": {
        "summary": "Проверка здоровья",
        "description": "Проверяет, что API отвечает и база данных выполняет запросы (`SELECT 1`).",
        "operationId": "getHealth",
        "responses": {
            "200": {
                "description": "Successful Response",
                "content": {
                    "application/json": {"schema": {"$ref": "#/components/schemas/HealthResponse"}}
                },
            },
            "503": {
                "description": "База данных недоступна",
                "content": {
                    "application/json": {
                        "schema": {"$ref": "#/components/schemas/HealthDegradedResponse"}
                    }
                },
            },
        },
    }
}


def committed_contract() -> dict[str, Any]:
    """Контракт из репозитория — тот, из которого генерируется клиент фронтенда."""
    contract: dict[str, Any] = json.loads(OPENAPI_FILE.read_text(encoding="utf-8"))
    return contract


def operation_of(contract: dict[str, Any], path: str, method: str) -> dict[str, Any]:
    operation: dict[str, Any] = contract["paths"][path][method]
    return operation


def json_schema_of(part: dict[str, Any]) -> dict[str, Any]:
    """Схема JSON в теле запроса или ответа операции."""
    schema: dict[str, Any] = part["content"]["application/json"]["schema"]
    return schema


def schema_of(contract: dict[str, Any], name: str) -> dict[str, Any]:
    schema: dict[str, Any] = contract["components"]["schemas"][name]
    return schema


def test_contract_contains_authentication_operations() -> None:
    """Сценарий «Файл контракта актуален»: четыре операции аутентификации с заданными
    `operationId`, телом запроса (обязательное — у получения токена и заглушки) и ответом
    200 с именованной схемой; создание запроса на вход обходится без тела."""
    contract = committed_contract()

    for path, (method, operation_id, request_schema, success_schema) in AUTH_OPERATIONS.items():
        operation = operation_of(contract, path, method)
        assert operation["operationId"] == operation_id, path
        if request_schema is None:
            assert "requestBody" not in operation, path
        else:
            assert operation["requestBody"]["required"] is True, path
            assert json_schema_of(operation["requestBody"]) == {
                "$ref": f"#/components/schemas/{request_schema}"
            }, path
        assert operation["responses"]["200"]["description"] == "Successful Response", path
        assert json_schema_of(operation["responses"]["200"]) == {
            "$ref": f"#/components/schemas/{success_schema}"
        }, path


def test_contract_contains_authentication_schemas() -> None:
    """Схемы запроса и ответа аутентификации: состав полей, обязательность и пределы."""
    contract = committed_contract()

    created = schema_of(contract, "LoginRequestResponse")
    assert set(created["properties"]) == {"login_token", "secret", "deep_link", "expires_in"}
    assert created["required"] == ["login_token", "secret", "deep_link", "expires_in"]
    for name in ("login_token", "secret", "deep_link"):
        assert created["properties"][name]["type"] == "string", name
    assert created["properties"]["expires_in"]["type"] == "integer"

    # Тело получения токена: токен и секрет — строго 43 символа алфавита base64url.
    poll = schema_of(contract, "LoginPollRequest")
    assert set(poll["properties"]) == {"login_token", "secret"}
    assert poll["required"] == ["login_token", "secret"]
    for name in ("login_token", "secret"):
        assert poll["properties"][name]["type"] == "string", name
        assert poll["properties"][name]["pattern"] == TOKEN_PATTERN, name

    assert schema_of(contract, "LoginPendingResponse") == {
        "type": "object",
        "title": "LoginPendingResponse",
        "description": "Запрос на вход ещё ожидает подтверждения в Telegram.",
        "properties": {
            "status": {
                "const": "pending",
                "default": "pending",
                "title": "Status",
                "type": "string",
            }
        },
    }
    assert schema_of(contract, "DevLoginRequest")["required"] == ["telegram_id"]
    # Границы чисел FastAPI записывает в контракт как числа с плавающей точкой: наибольшее
    # 64-битное целое (2^63 − 1) в них не представимо и округляется до 2^63.
    assert schema_of(contract, "DevLoginRequest")["properties"]["telegram_id"] == {
        "type": "integer",
        "exclusiveMinimum": 0.0,
        "maximum": float(MAX_TELEGRAM_ID),
        "title": "Telegram Id",
    }
    assert schema_of(contract, "DevLoginRequest")["properties"]["name"] == {
        "anyOf": [
            {"type": "string", "maxLength": 255, "minLength": 1},
            {"type": "null"},
        ],
        "title": "Name",
    }
    assert schema_of(contract, "UserResponse") == {
        "type": "object",
        "title": "UserResponse",
        "description": "Пользователь, которому выдан токен.",
        "properties": {
            "id": {"type": "string", "format": "uuid", "title": "Id"},
            "name": {"type": "string", "title": "Name"},
            "telegram_id": {"type": "integer", "title": "Telegram Id"},
        },
        "required": ["id", "name", "telegram_id"],
    }
    assert schema_of(contract, "TokenResponse")["required"] == [
        "access_token",
        "token_type",
        "expires_in",
        "user",
    ]
    assert schema_of(contract, "TokenResponse")["properties"]["token_type"] == {
        "type": "string",
        "const": "Bearer",
        "title": "Token Type",
    }
    assert schema_of(contract, "TokenResponse")["properties"]["user"] == {
        "$ref": "#/components/schemas/UserResponse"
    }
    assert schema_of(contract, "TokenResponse")["properties"]["expires_in"] == {
        "type": "integer",
        "title": "Expires In",
    }
    assert schema_of(contract, "ErrorResponse") == {
        "type": "object",
        "title": "ErrorResponse",
        "description": 'Тело ошибки в проектной форме: `{"detail": "<сообщение>"}`.',
        "properties": {"detail": {"type": "string", "title": "Detail"}},
        "required": ["detail"],
    }


@pytest.mark.parametrize(
    ("path", "code", "description"),
    [
        ("/api/auth/telegram", "503", LOGIN_UNAVAILABLE_DETAIL),
        ("/api/auth/telegram", "413", REQUEST_TOO_LARGE_DETAIL),
        ("/api/auth/telegram/poll", "410", LOGIN_REQUEST_GONE_DETAIL),
        ("/api/auth/telegram/poll", "413", REQUEST_TOO_LARGE_DETAIL),
        ("/api/auth/dev", "404", STUB_DISABLED_DESCRIPTION),
        ("/api/auth/dev", "413", REQUEST_TOO_LARGE_DETAIL),
        ("/api/me", "401", UNAUTHORIZED_DETAIL),
    ],
)
def test_error_responses_are_documented_with_project_error_model(
    path: str, code: str, description: str
) -> None:
    """Коды 503 (создание запроса), 410 (получение токена), 404 (заглушка), 413 (все
    `POST` входа) и 401 (`/me`) описаны с моделью ошибки."""
    method, _, _, _ = AUTH_OPERATIONS[path]
    response = operation_of(committed_contract(), path, method)["responses"][code]

    assert response["description"] == description
    assert json_schema_of(response) == ERROR_SCHEMA


def test_login_operations_document_exactly_the_planned_codes() -> None:
    """Сценарий «Файл контракта актуален»: набор кодов операций входа через Telegram точен.
    Создание запроса — 200, 413 и 503, без тела запроса и без 422; получение токена —
    200 с токеном, 202 с ожиданием (`LoginPendingResponse`), 410, 413 и штатное 422.
    Незапланированный код в контракте был бы замечен."""
    contract = committed_contract()
    operations = {
        operation_id: operation_of(contract, path, method)
        for path, (method, operation_id, _, _) in AUTH_OPERATIONS.items()
        if operation_id in LOGIN_RESPONSE_CODES
    }

    assert set(operations) == set(LOGIN_RESPONSE_CODES)
    for operation_id, operation in operations.items():
        assert set(operation["responses"]) == LOGIN_RESPONSE_CODES[operation_id], operation_id
    assert "requestBody" not in operations["postAuthTelegram"]
    waiting = operations["postAuthTelegramPoll"]["responses"]["202"]
    assert json_schema_of(waiting) == {"$ref": "#/components/schemas/LoginPendingResponse"}
    assert waiting["description"]


def test_security_scheme_is_declared_once_and_only_for_protected_routes() -> None:
    """Сценарий «Схема в контракте»: `GET /api/me` и все операции счетов объявляют схему
    `HTTPBearer`, операции входа (создание запроса, получение токена, заглушка) обходятся
    без авторизации; схема безопасности в контракте ровно одна. Порядок защищённых
    операций — как в отсортированном файле контракта."""
    contract = committed_contract()

    assert contract["components"]["securitySchemes"] == {
        "HTTPBearer": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}
    }
    for path, (method, *_rest) in AUTH_OPERATIONS.items():
        expected: list[dict[str, list[str]]] | None = (
            [{"HTTPBearer": []}] if path == "/api/me" else None
        )
        assert operation_of(contract, path, method).get("security") == expected, path
    protected = [
        operation["operationId"]
        for path_item in contract["paths"].values()
        for operation in path_item.values()
        if isinstance(operation, dict) and "security" in operation
    ]
    assert protected == [
        "getAccounts",
        "postAccounts",
        "deleteAccountsByAccountId",
        "patchAccountsByAccountId",
        "getAccountsByAccountIdBalances",
        "getAccountsByAccountIdInvites",
        "postAccountsByAccountIdInvites",
        "deleteAccountsByAccountIdInvitesByInviteId",
        "getAccountsByAccountIdMembers",
        "deleteAccountsByAccountIdMembersByUserId",
        "getAccountsByAccountIdOperations",
        "postAccountsByAccountIdOperations",
        "postInvitesJoin",
        "getMe",
        "deleteOperationsByOperationId",
        "patchOperationsByOperationId",
        "postOperationsByOperationIdTransition",
    ]
    assert "security" not in operation_of(contract, "/api/health", "get")


def test_health_operation_is_unchanged_by_authentication_endpoints() -> None:
    """Сценарий «Прежние идентификаторы не изменились»: `GET /api/health` — тот же `getHealth`
    с прежними параметрами, идентификатором и ответами."""
    contract = committed_contract()

    assert contract["paths"]["/api/health"] == HEALTH_PATH_ITEM_BEFORE_AUTH
    assert contract["info"] == {"title": APP_TITLE, "version": __version__}


@pytest.mark.parametrize("dev_auth_enabled", [False, True], ids=["stub-off", "stub-on"])
def test_contract_is_the_same_in_dev_and_prod(tmp_path: Path, dev_auth_enabled: bool) -> None:
    """Сценарий «Контракт одинаков в любом окружении»: экспорт не зависит от `APP_ENV`
    и `DEV_AUTH_ENABLED` и всегда содержит заглушку входа с описанным ответом 404."""
    exports = []
    for app_env in ("dev", "test", "prod"):
        path = tmp_path / f"{app_env}.json"
        exports.append(
            export_contract(
                create_app(make_test_settings(app_env=app_env, dev_auth_enabled=dev_auth_enabled)),
                path,
            )
        )

    assert len(set(exports)) == 1
    assert exports[0] == OPENAPI_FILE.read_text(encoding="utf-8")
    contract = json.loads(exports[0])
    stub = operation_of(contract, "/api/auth/dev", "post")
    assert stub["operationId"] == "postAuthDev"
    assert json_schema_of(stub["responses"]["404"]) == ERROR_SCHEMA


# --- Контракт счетов: сценарии требования «Контракт содержит операции счетов» ---

ACCOUNTS_LIST_PATH = "/api/accounts"
ACCOUNTS_ITEM_PATH = "/api/accounts/{account_id}"
ACCOUNT_SECURITY: list[dict[str, list[str]]] = [{"HTTPBearer": []}]

# «Путь, метод, operationId, схема тела запроса или `None`» — в порядке регистрации маршрутов.
ACCOUNT_OPERATIONS = [
    (ACCOUNTS_LIST_PATH, "get", "getAccounts", None),
    (ACCOUNTS_LIST_PATH, "post", "postAccounts", "AccountNameRequest"),
    (ACCOUNTS_ITEM_PATH, "patch", "patchAccountsByAccountId", "AccountNameRequest"),
    (ACCOUNTS_ITEM_PATH, "delete", "deleteAccountsByAccountId", None),
]

# Успех операции → код ответа (схема — `$ref` на `AccountResponse`, у списка — на список).
ACCOUNT_SUCCESS_CODES = {
    "getAccounts": "200",
    "postAccounts": "201",
    "patchAccountsByAccountId": "200",
    "deleteAccountsByAccountId": "204",
}


@pytest.mark.parametrize(("path", "method", "operation_id", "request_schema"), ACCOUNT_OPERATIONS)
def test_contract_contains_accounts_operations(
    path: str, method: str, operation_id: str, request_schema: str | None
) -> None:
    """Сценарии «Файл контракта актуален» и «Каждая операция счетов защищена схемой»:
    четыре операции с заданными `operationId`, телом (или его отсутствием) и схемой
    безопасности `HTTPBearer`."""
    operation = operation_of(committed_contract(), path, method)

    assert operation["operationId"] == operation_id
    if request_schema is None:
        assert "requestBody" not in operation, operation_id
    else:
        assert operation["requestBody"]["required"] is True, operation_id
        assert json_schema_of(operation["requestBody"]) == {
            "$ref": f"#/components/schemas/{request_schema}"
        }, operation_id
    assert operation["security"] == ACCOUNT_SECURITY, operation_id


@pytest.mark.parametrize(
    ("method", "operation_id"),
    [("patch", "patchAccountsByAccountId"), ("delete", "deleteAccountsByAccountId")],
)
def test_account_operations_take_a_single_uuid_path_parameter(
    method: str, operation_id: str
) -> None:
    """Единственный параметр операций с идентификатором — `account_id`: в пути,
    обязательный, строка в формате UUID."""
    operation = operation_of(committed_contract(), ACCOUNTS_ITEM_PATH, method)

    (parameter,) = operation["parameters"]
    assert parameter["name"] == "account_id"
    assert parameter["in"] == "path"
    assert parameter["required"] is True
    assert parameter["schema"]["type"] == "string"
    assert parameter["schema"]["format"] == "uuid"


def test_accounts_operations_document_success_responses() -> None:
    """Коды успеха: 200 у списка (`$ref` на `AccountListResponse` — без встроенной схемы
    массива), 201 у создания и 200 у переименования (`$ref` на `AccountResponse`),
    204 у удаления — без `content`."""
    contract = committed_contract()
    listing = operation_of(contract, ACCOUNTS_LIST_PATH, "get")
    created = operation_of(contract, ACCOUNTS_LIST_PATH, "post")
    renamed = operation_of(contract, ACCOUNTS_ITEM_PATH, "patch")
    deleted = operation_of(contract, ACCOUNTS_ITEM_PATH, "delete")

    assert json_schema_of(listing["responses"]["200"]) == {
        "$ref": "#/components/schemas/AccountListResponse"
    }
    assert json_schema_of(created["responses"]["201"]) == {
        "$ref": "#/components/schemas/AccountResponse"
    }
    assert json_schema_of(renamed["responses"]["200"]) == {
        "$ref": "#/components/schemas/AccountResponse"
    }
    # Служебный заголовок встроенного массива (`Response Getaccounts`) в файл не попадает.
    assert "Response Getaccounts" not in json.dumps(contract, ensure_ascii=False)
    assert deleted["responses"]["204"] == {"description": "Successful Response"}


def test_account_list_response_is_a_named_array_component() -> None:
    """Компонента `AccountListResponse`: массив элементов `AccountResponse` с описанием,
    которое клиент читает из контракта."""
    component = schema_of(committed_contract(), "AccountListResponse")

    assert component["type"] == "array"
    assert component["items"] == {"$ref": "#/components/schemas/AccountResponse"}
    assert component["description"]
    assert "Response Getaccounts" not in OPENAPI_FILE.read_text(encoding="utf-8")


# «Путь, метод, код, описание» — ответы ошибок, документированные операциями счетов.
ACCOUNT_ERROR_RESPONSES = [
    (ACCOUNTS_LIST_PATH, "get", "401", UNAUTHORIZED_DETAIL),
    (ACCOUNTS_LIST_PATH, "post", "401", UNAUTHORIZED_DETAIL),
    (ACCOUNTS_LIST_PATH, "post", "413", REQUEST_TOO_LARGE_DETAIL),
    (ACCOUNTS_ITEM_PATH, "patch", "401", UNAUTHORIZED_DETAIL),
    (ACCOUNTS_ITEM_PATH, "patch", "403", OWNER_ONLY_DESCRIPTION),
    (ACCOUNTS_ITEM_PATH, "patch", "404", ACCOUNT_NOT_FOUND_DESCRIPTION),
    (ACCOUNTS_ITEM_PATH, "patch", "413", REQUEST_TOO_LARGE_DETAIL),
    (ACCOUNTS_ITEM_PATH, "delete", "401", UNAUTHORIZED_DETAIL),
    (ACCOUNTS_ITEM_PATH, "delete", "403", OWNER_ONLY_DESCRIPTION),
    (ACCOUNTS_ITEM_PATH, "delete", "404", ACCOUNT_NOT_FOUND_DESCRIPTION),
]


@pytest.mark.parametrize(("path", "method", "code", "description"), ACCOUNT_ERROR_RESPONSES)
def test_accounts_error_responses_are_documented_with_project_error_model(
    path: str, method: str, code: str, description: str
) -> None:
    """Коды 401 (все четыре операции), 403 (переименование и удаление), 404 (переименование
    и удаление) и 413 (создание и переименование) описаны с моделью ошибки проекта."""
    response = operation_of(committed_contract(), path, method)["responses"][code]

    assert response["description"] == description
    assert json_schema_of(response) == ERROR_SCHEMA


@pytest.mark.parametrize(("path", "method", "operation_id", "request_schema"), ACCOUNT_OPERATIONS)
def test_accounts_operations_document_exactly_the_planned_codes(
    path: str, method: str, operation_id: str, request_schema: str | None
) -> None:
    """Помимо успеха (и штатного 422 у операций с телом или параметром) операции описывают
    только запланированные коды ошибок: 401 — везде, 404 — с идентификатором, 413 — с телом.
    Незапланированный код в контракте был бы замечен."""
    operation = operation_of(committed_contract(), path, method)
    responses = operation["responses"]

    documented = {
        code
        for error_path, error_method, code, _ in ACCOUNT_ERROR_RESPONSES
        if (error_path, error_method) == (path, method)
    }
    validation = {"422"} if request_schema is not None or method != "get" else set()
    assert set(responses) == {ACCOUNT_SUCCESS_CODES[operation_id], *documented} | validation


def test_contract_contains_accounts_schemas() -> None:
    """Схемы запроса и ответа счетов: состав полей, обязательность, границы имени,
    перечисление роли, формат даты и непустые описания полей (сценарий
    «Описания для клиента»)."""
    contract = committed_contract()

    name_request = schema_of(contract, "AccountNameRequest")
    assert set(name_request["properties"]) == {"name"}
    assert name_request["required"] == ["name"]
    name = name_request["properties"]["name"]
    assert name["type"] == "string"
    assert name["minLength"] == 1
    assert name["maxLength"] == 100
    assert name["description"]

    account = schema_of(contract, "AccountResponse")
    assert set(account["properties"]) == {"id", "name", "role", "created_at"}
    assert set(account["required"]) == {"id", "name", "role", "created_at"}
    properties = account["properties"]
    assert properties["id"]["type"] == "string"
    assert properties["id"]["format"] == "uuid"
    assert properties["name"]["type"] == "string"
    assert properties["role"]["type"] == "string"
    assert properties["role"]["enum"] == ["owner", "member"]
    assert properties["role"]["description"]
    assert properties["created_at"]["type"] == "string"
    assert properties["created_at"]["format"] == "date-time"


def test_accounts_descriptions_for_the_client_are_in_the_contract() -> None:
    """Сценарий «Описания для клиента»: описание операции `getAccounts` сообщает порядок
    списка и упоминает общие счета; поля `name` схемы запроса и `role` схемы ответа имеют
    непустое описание."""
    contract = committed_contract()

    description = operation_of(contract, ACCOUNTS_LIST_PATH, "get")["description"]
    assert "в порядке создания" in description
    assert "общие" in description
    assert schema_of(contract, "AccountNameRequest")["properties"]["name"]["description"]
    assert schema_of(contract, "AccountResponse")["properties"]["role"]["description"]


# --- Контракт совместного доступа: сценарии требований «Контракт содержит операции
# приглашений», «Контракт содержит операции участников и присоединения», «Контракт описывает
# ответы операций совместного доступа» и «Контракт описывает обе формы ответа 422 удаления
# участника» ---

INVITES_PATH = "/api/accounts/{account_id}/invites"
INVITE_PATH = "/api/accounts/{account_id}/invites/{invite_id}"
MEMBERS_PATH = "/api/accounts/{account_id}/members"
MEMBER_PATH = "/api/accounts/{account_id}/members/{user_id}"
JOIN_PATH = "/api/invites/join"

# «Путь, метод, operationId, схема тела или `None`, код успеха, схема успеха или `None`,
# параметры пути» — в порядке регистрации маршрутов.
SHARING_OPERATIONS = [
    (
        INVITES_PATH,
        "post",
        "postAccountsByAccountIdInvites",
        None,
        "201",
        "InviteCreatedResponse",
        ["account_id"],
    ),
    (
        INVITES_PATH,
        "get",
        "getAccountsByAccountIdInvites",
        None,
        "200",
        "InviteListResponse",
        ["account_id"],
    ),
    (
        INVITE_PATH,
        "delete",
        "deleteAccountsByAccountIdInvitesByInviteId",
        None,
        "204",
        None,
        ["account_id", "invite_id"],
    ),
    (
        MEMBERS_PATH,
        "get",
        "getAccountsByAccountIdMembers",
        None,
        "200",
        "MemberListResponse",
        ["account_id"],
    ),
    (
        MEMBER_PATH,
        "delete",
        "deleteAccountsByAccountIdMembersByUserId",
        None,
        "204",
        None,
        ["account_id", "user_id"],
    ),
    (JOIN_PATH, "post", "postInvitesJoin", "InviteJoinRequest", "200", "AccountResponse", []),
]
MEMBER_REMOVAL = "deleteAccountsByAccountIdMembersByUserId"

# «operationId → документированные коды ошибок» — кроме успеха и штатного 422.
SHARING_ERROR_CODES = {
    "postAccountsByAccountIdInvites": {"401", "403", "404", "409"},
    "getAccountsByAccountIdInvites": {"401", "403", "404"},
    "deleteAccountsByAccountIdInvitesByInviteId": {"401", "403", "404"},
    "getAccountsByAccountIdMembers": {"401", "404"},
    MEMBER_REMOVAL: {"401", "403", "404"},
    "postInvitesJoin": {"401", "404", "409", "413"},
}
HTTP_VALIDATION_SCHEMA = {"$ref": "#/components/schemas/HTTPValidationError"}


def test_contract_contains_sharing_operations() -> None:
    """Сценарии «Файл контракта актуален», «Схемы приглашений» и «Схемы участников и
    присоединения»: шесть операций с заданными `operationId`, параметрами пути в формате
    UUID, телом (обязательное — только у присоединения) и кодами успеха с именованными
    схемами; `requestBody` у операций без тела нет; набор кодов каждой операции — успех,
    штатный 422 и только запланированные ошибки; служебных схем в контракте нет."""
    contract = committed_contract()

    for (
        path,
        method,
        operation_id,
        body,
        success_code,
        success_schema,
        parameters,
    ) in SHARING_OPERATIONS:
        operation = operation_of(contract, path, method)
        assert operation["operationId"] == operation_id
        assert operation["security"] == ACCOUNT_SECURITY, operation_id
        assert [parameter["name"] for parameter in operation.get("parameters", [])] == parameters
        for parameter in operation.get("parameters", []):
            assert (
                parameter["in"],
                parameter["required"],
                parameter["schema"]["type"],
                parameter["schema"]["format"],
            ) == ("path", True, "string", "uuid"), (operation_id, parameter)
        if body is None:
            assert "requestBody" not in operation, operation_id
        else:
            assert operation["requestBody"]["required"] is True, operation_id
            assert json_schema_of(operation["requestBody"]) == {
                "$ref": f"#/components/schemas/{body}"
            }, operation_id
        success = operation["responses"][success_code]
        if success_schema is None:
            assert success == {"description": "Successful Response"}, operation_id
        else:
            assert json_schema_of(success) == {"$ref": f"#/components/schemas/{success_schema}"}, (
                operation_id
            )
        assert set(operation["responses"]) == {
            success_code,
            "422",
            *SHARING_ERROR_CODES[operation_id],
        }, operation_id

    assert not [name for name in contract["components"]["schemas"] if name.startswith("Probe")]
    assert '"title": "Response ' not in json.dumps(contract, ensure_ascii=False)


def test_invite_creation_description_names_only_the_web_link() -> None:
    """Ссылку приглашения клиент составляет как `<origin>/join/<token>` (требование
    «Ссылка приглашения»): описание создания приглашения в контракте называет веб-ссылку
    и не упоминает прямую ссылку бота с параметром запуска Telegram."""
    description = operation_of(committed_contract(), INVITES_PATH, "post")["description"]

    assert "`<origin>/join/<token>`" in description
    assert "startapp" not in description
    assert "t.me" not in description


def test_sharing_error_responses_are_documented_with_project_error_model() -> None:
    """Сценарии «Коды ответов» и «Единая схема безопасности»: 401 — у всех шести операций;
    403 — у создания, списка и отзыва приглашений и удаления участника; 404 — у всех
    шести; 409 — у создания приглашения и присоединения; 413 — у присоединения; каждый из
    этих ответов описан моделью ошибки проекта с непустым описанием, а схема безопасности
    в контракте по-прежнему одна."""
    contract = committed_contract()

    for path, method, operation_id, *_ in SHARING_OPERATIONS:
        responses = operation_of(contract, path, method)["responses"]
        for code in SHARING_ERROR_CODES[operation_id]:
            assert json_schema_of(responses[code]) == ERROR_SCHEMA, (operation_id, code)
            assert responses[code]["description"], (operation_id, code)
    assert set(contract["components"]["securitySchemes"]) == {"HTTPBearer"}


def test_member_removal_422_is_a_union_of_both_error_shapes() -> None:
    """Сценарий «Две формы 422»: ответ 422 удаления участника — `anyOf` ровно из двух
    ссылок, на `HTTPValidationError` и `ErrorResponse`, с непустым описанием; у остальных
    пяти операций 422 — стандартная ссылка на `HTTPValidationError`; все три компонента
    присутствуют в контракте."""
    contract = committed_contract()

    removal_422 = operation_of(contract, MEMBER_PATH, "delete")["responses"]["422"]
    assert json_schema_of(removal_422) == {"anyOf": [HTTP_VALIDATION_SCHEMA, ERROR_SCHEMA]}
    assert removal_422["description"]
    for path, method, operation_id, *_ in SHARING_OPERATIONS:
        if operation_id != MEMBER_REMOVAL:
            operation = operation_of(contract, path, method)
            assert json_schema_of(operation["responses"]["422"]) == HTTP_VALIDATION_SCHEMA
    assert {"HTTPValidationError", "ValidationError", "ErrorResponse"} <= set(
        contract["components"]["schemas"]
    )


def test_contract_contains_sharing_schemas() -> None:
    """Схемы совместного доступа: тело присоединения — обязательный `token` (строка
    1–128 символов); ответ создания — обязательные `id`, `token`, `expires_at`,
    `created_at`; элемент списка приглашений — `id`, `created_at`, `expires_at` без токена;
    участник — `user_id`, `name`, `role` (`owner` | `member`), `joined_at` с описаниями
    полей; оба списка — именованные компоненты-массивы."""
    contract = committed_contract()

    join = schema_of(contract, "InviteJoinRequest")
    assert join["required"] == ["token"]
    assert set(join["properties"]) == {"token"}
    assert (
        join["properties"]["token"]["type"],
        join["properties"]["token"]["minLength"],
        join["properties"]["token"]["maxLength"],
    ) == ("string", 1, 128)

    assert set(schema_of(contract, "InviteCreatedResponse")["required"]) == {
        "id",
        "token",
        "expires_at",
        "created_at",
    }
    assert set(schema_of(contract, "InviteResponse")["required"]) == {
        "id",
        "created_at",
        "expires_at",
    }
    invite_list = schema_of(contract, "InviteListResponse")
    assert (invite_list["type"], invite_list["items"]) == (
        "array",
        {"$ref": "#/components/schemas/InviteResponse"},
    )

    member = schema_of(contract, "MemberResponse")
    assert set(member["required"]) == {"user_id", "name", "role", "joined_at"}
    properties = member["properties"]
    assert properties["role"]["enum"] == ["owner", "member"]
    assert (
        properties["user_id"]["format"],
        properties["name"]["type"],
        properties["joined_at"]["format"],
    ) == ("uuid", "string", "date-time")
    assert all("description" in property for property in properties.values())
    member_list = schema_of(contract, "MemberListResponse")
    assert (member_list["type"], member_list["items"]) == (
        "array",
        {"$ref": "#/components/schemas/MemberResponse"},
    )


# --- Контракт операций и балансов: сценарии требований «Контракт содержит маршруты операций»
# и «Контракт содержит маршрут балансов» ---

OPERATIONS_LIST_PATH = "/api/accounts/{account_id}/operations"
OPERATIONS_ITEM_PATH = "/api/operations/{operation_id}"
TRANSITION_PATH = "/api/operations/{operation_id}/transition"
BALANCES_PATH = "/api/accounts/{account_id}/balances"
OPERATION_GROUPS = ["purchased", "planned", "candidate"]

# «Путь, метод, operationId, схема тела или `None`, код успеха, схема успеха или `None`,
# параметры пути» — в порядке регистрации маршрутов.
OPERATION_ROUTES = [
    (
        OPERATIONS_LIST_PATH,
        "get",
        "getAccountsByAccountIdOperations",
        None,
        "200",
        "OperationListResponse",
        ["account_id"],
    ),
    (
        OPERATIONS_LIST_PATH,
        "post",
        "postAccountsByAccountIdOperations",
        "OperationCreateRequest",
        "201",
        "OperationResponse",
        ["account_id"],
    ),
    (
        BALANCES_PATH,
        "get",
        "getAccountsByAccountIdBalances",
        None,
        "200",
        "AccountBalancesResponse",
        ["account_id"],
    ),
    (
        OPERATIONS_ITEM_PATH,
        "patch",
        "patchOperationsByOperationId",
        "OperationUpdateRequest",
        "200",
        "OperationResponse",
        ["operation_id"],
    ),
    (
        OPERATIONS_ITEM_PATH,
        "delete",
        "deleteOperationsByOperationId",
        None,
        "204",
        None,
        ["operation_id"],
    ),
    (
        TRANSITION_PATH,
        "post",
        "postOperationsByOperationIdTransition",
        "OperationTransitionRequest",
        "200",
        "OperationResponse",
        ["operation_id"],
    ),
]

# «operationId → точный набор кодов ответов»: успех, штатный 422 и только запланированные
# ошибки (401 — везде, 404 — везде, 413 — у операций с телом).
OPERATION_RESPONSE_CODES = {
    "getAccountsByAccountIdOperations": {"200", "401", "404", "422"},
    "postAccountsByAccountIdOperations": {"201", "401", "404", "413", "422"},
    "getAccountsByAccountIdBalances": {"200", "401", "404", "422"},
    "patchOperationsByOperationId": {"200", "401", "404", "413", "422"},
    "deleteOperationsByOperationId": {"204", "401", "404", "422"},
    "postOperationsByOperationIdTransition": {"200", "401", "404", "413", "422"},
}
# Операции, чей 422 бывает двух форм — стандартный список и строка проекта.
OPERATIONS_WITH_BUSINESS_422 = {
    "patchOperationsByOperationId",
    "postOperationsByOperationIdTransition",
}
RESPONSE_FIELDS = {"id", "amount", "type", "description", "date", "group", "created_at"}


def nullable(property_schema: dict[str, Any]) -> bool:
    """Допускает ли поле значение `null`."""
    return {"type": "null"} in property_schema.get("anyOf", [])


def test_contract_contains_operation_routes() -> None:
    """Сценарии «Файл контракта актуален», «Схемы операций», «Коды ответов операций» и
    «Схема балансов»: шесть операций с заданными `operationId`, параметрами пути в формате
    UUID и кодами успеха с именованными схемами (удаление — 204 без `content`); у списка —
    необязательный параметр запроса `group` с тремя значениями; набор кодов каждой операции
    точный, ошибки кроме 422 описаны моделью ошибки проекта; схема безопасности `HTTPBearer`
    у каждой; `amount` — с шаблоном суммы, `date` — с форматом даты; в теле изменения
    `amount`, `type` и `group` необязательны и не допускают `null`, а `description` и `date`
    допускают; балансы — обязательные строки с шаблоном со знаком; `to` — два значения."""
    contract = committed_contract()

    for (
        path,
        method,
        operation_id,
        body,
        success_code,
        success_schema,
        parameters,
    ) in OPERATION_ROUTES:
        operation = operation_of(contract, path, method)
        assert operation["operationId"] == operation_id
        assert operation["security"] == ACCOUNT_SECURITY, operation_id
        declared = operation.get("parameters", [])
        path_parameters = [parameter for parameter in declared if parameter["in"] == "path"]
        assert [parameter["name"] for parameter in path_parameters] == parameters, operation_id
        for parameter in path_parameters:
            assert (
                parameter["required"],
                parameter["schema"]["type"],
                parameter["schema"]["format"],
            ) == (True, "string", "uuid"), (operation_id, parameter)
        if body is None:
            assert "requestBody" not in operation, operation_id
        else:
            assert operation["requestBody"]["required"] is True, operation_id
            assert json_schema_of(operation["requestBody"]) == {
                "$ref": f"#/components/schemas/{body}"
            }, operation_id
        success = operation["responses"][success_code]
        if success_schema is None:
            assert success == {"description": "Successful Response"}, operation_id
        else:
            assert json_schema_of(success) == {"$ref": f"#/components/schemas/{success_schema}"}, (
                operation_id
            )
        assert set(operation["responses"]) == OPERATION_RESPONSE_CODES[operation_id], operation_id
        for code, response in operation["responses"].items():
            if code not in (success_code, "422"):
                assert json_schema_of(response) == ERROR_SCHEMA, (operation_id, code)
                assert response["description"], (operation_id, code)

    (group,) = [
        parameter
        for parameter in operation_of(contract, OPERATIONS_LIST_PATH, "get")["parameters"]
        if parameter["in"] == "query"
    ]
    assert (group["name"], group["required"]) == ("group", False)
    assert group["schema"]["anyOf"][0]["enum"] == OPERATION_GROUPS
    assert nullable(group["schema"])

    create = schema_of(contract, "OperationCreateRequest")
    assert create["required"] == ["amount", "type", "group"]
    assert create["properties"]["amount"]["pattern"] == AMOUNT_PATTERN
    assert create["properties"]["type"]["enum"] == ["income", "expense"]
    assert create["properties"]["group"]["enum"] == OPERATION_GROUPS

    response = schema_of(contract, "OperationResponse")
    assert set(response["required"]) == RESPONSE_FIELDS == set(response["properties"])
    assert response["properties"]["amount"]["pattern"] == AMOUNT_PATTERN
    assert response["properties"]["date"]["anyOf"][0]["format"] == "date"
    assert schema_of(contract, "OperationListResponse")["items"] == {
        "$ref": "#/components/schemas/OperationResponse"
    }

    update = schema_of(contract, "OperationUpdateRequest")
    assert not update.get("required")
    assert {name: nullable(item) for name, item in update["properties"].items()} == {
        "amount": False,
        "type": False,
        "description": True,
        "date": True,
        "group": False,
    }
    assert update["properties"]["amount"]["pattern"] == AMOUNT_PATTERN

    balances = schema_of(contract, "AccountBalancesResponse")
    assert balances["required"] == ["balance", "projected_balance"]
    assert set(balances["properties"]) == {"balance", "projected_balance"}
    for name in ("balance", "projected_balance"):
        assert balances["properties"][name]["pattern"] == BALANCE_PATTERN, name

    transition = schema_of(contract, "OperationTransitionRequest")
    assert transition["required"] == ["to"]
    assert transition["properties"]["to"]["enum"] == ["planned", "purchased"]


def test_patch_and_transition_document_both_forms_of_422() -> None:
    """Сценарий «Коды ответов операций»: ответ 422 изменения и перехода бывает двух форм и
    описан `anyOf` ровно из двух ссылок — на `HTTPValidationError` и `ErrorResponse` — с
    непустым описанием; у остальных четырёх операций 422 — стандартная ссылка; служебных
    схем вида `Response …` в контракте нет."""
    contract = committed_contract()

    for path, method, operation_id, *_ in OPERATION_ROUTES:
        response_422 = operation_of(contract, path, method)["responses"]["422"]
        if operation_id in OPERATIONS_WITH_BUSINESS_422:
            assert json_schema_of(response_422) == {
                "anyOf": [HTTP_VALIDATION_SCHEMA, ERROR_SCHEMA]
            }, operation_id
            assert response_422["description"], operation_id
        else:
            assert json_schema_of(response_422) == HTTP_VALIDATION_SCHEMA, operation_id
    assert not [name for name in contract["components"]["schemas"] if name.startswith("Probe")]
    assert '"title": "Response ' not in json.dumps(contract, ensure_ascii=False)


class ProbeCreateRequest(BaseModel):
    """Тело запроса пробного маршрута — существует только в этом тестовом модуле."""

    name: str
    amount: int


class ProbeResponse(BaseModel):
    id: str
    name: str


class ProbeUnavailableResponse(BaseModel):
    status: Literal["unavailable"]


PROBE_PATH = f"{API_PREFIX}/probes/{{probe_id}}"
UNAVAILABLE_DESCRIPTION = "Хранилище недоступно"


def app_with_probe_route() -> FastAPI:
    """Приложение с «богатым» эндпоинтом: параметр пути, тело запроса, модель ответа
    и ещё один код ответа. В настоящем приложении такого маршрута нет."""
    app = create_app(make_test_settings())
    router = APIRouter()

    @router.post(
        "/probes/{probe_id}",
        response_model=ProbeResponse,
        responses={
            503: {"model": ProbeUnavailableResponse, "description": UNAVAILABLE_DESCRIPTION}
        },
    )
    async def create_probe(probe_id: int, payload: ProbeCreateRequest) -> ProbeResponse:
        return ProbeResponse(id=str(probe_id), name=payload.name)

    app.include_router(router, prefix=API_PREFIX)
    return app


def test_new_endpoint_lands_in_export_with_parameters_and_schemas(tmp_path: Path) -> None:
    """Сценарий «Новый эндпоинт попадает в экспорт»: путь, параметры и схемы запроса и ответа."""
    path = tmp_path / "openapi.json"

    export_contract(app_with_probe_route(), path)

    schema = json.loads(path.read_text(encoding="utf-8"))
    operation = schema["paths"][PROBE_PATH]["post"]
    assert operation["operationId"] == "postProbesByProbeId"

    (parameter,) = operation["parameters"]
    assert parameter["name"] == "probe_id"
    assert parameter["in"] == "path"
    assert parameter["required"] is True
    assert parameter["schema"]["type"] == "integer"

    assert operation["requestBody"]["required"] is True
    json_content = operation["requestBody"]["content"]["application/json"]
    assert json_content["schema"] == {"$ref": "#/components/schemas/ProbeCreateRequest"}

    responses = operation["responses"]
    assert responses["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ProbeResponse"
    }
    assert responses["503"]["description"] == UNAVAILABLE_DESCRIPTION
    assert responses["503"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ProbeUnavailableResponse"
    }

    components = schema["components"]["schemas"]
    assert components["ProbeCreateRequest"]["required"] == ["name", "amount"]
    assert components["ProbeCreateRequest"]["properties"]["name"]["type"] == "string"
    assert components["ProbeCreateRequest"]["properties"]["amount"]["type"] == "integer"
    assert components["ProbeResponse"]["required"] == ["id", "name"]
    assert components["ProbeUnavailableResponse"]["properties"]["status"]["const"] == "unavailable"


def test_probe_route_never_reaches_the_real_app_or_the_committed_contract() -> None:
    real = create_app().openapi()

    assert PROBE_PATH not in real["paths"]
    assert not [name for name in real["components"]["schemas"] if name.startswith("Probe")]
    assert "Probe" not in OPENAPI_FILE.read_text(encoding="utf-8")


# То же, что делает консольная команда `api-check-openapi` (см. [project.scripts]).
CHECK_CLI = """
from app import cli

raise SystemExit(cli.check_openapi())
"""

# Команда проверки против приложения, в которое добавлен эндпоинт без экспорта контракта.
CHECK_CLI_WITH_CHANGED_ENDPOINT = """
from fastapi import APIRouter

from app import cli
from app.api.router import API_PREFIX
from app.main import create_app as create_real_app


def create_app_with_new_endpoint(settings=None):
    app = create_real_app(settings)
    router = APIRouter()

    @router.get("/changed-without-export")
    async def changed() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(router, prefix=API_PREFIX)
    return app


cli.create_app = create_app_with_new_endpoint
raise SystemExit(cli.check_openapi())
"""

# Команда экспорта с перенаправленным файлом контракта: настоящая точка входа пишет
# в `apps/api/openapi.json`, а тест не должен трогать файл в репозитории.
EXPORT_CLI = """
import sys
from pathlib import Path

from app import cli
from app.core import openapi

openapi.OPENAPI_FILE = Path(sys.argv[1])
raise SystemExit(cli.export_openapi())
"""


def run_cli(
    source: str | None,
    cwd: Path,
    env: Mapping[str, str] | None = None,
    *args: str,
) -> subprocess.CompletedProcess[str]:
    """Запускает настоящую консольную команду `api-check-openapi` (или её эквивалент
    с подменённым приложением) отдельным процессом и возвращает код выхода."""
    command = (
        [str(Path(sys.executable).parent / "api-check-openapi")]
        if source is None
        else [sys.executable, "-c", source, *args]
    )
    return subprocess.run(command, cwd=cwd, env=env, capture_output=True, text=True, check=False)


def environment_unfit_for_serving() -> dict[str, str]:
    """Окружение, с которым сервис не запускается: `APP_ENV=prod` без `CORS_ORIGINS`."""
    return child_environment(APP_ENV="prod")


def test_check_cli_exits_zero_when_contract_is_in_sync(tmp_path: Path) -> None:
    """Сценарий «Файл актуален»: команда завершается с кодом 0 — и не зависит от того,
    из какого каталога запущена."""
    result = run_cli(None, tmp_path)

    assert result.returncode == 0, result.stderr
    assert "Контракт API актуален" in result.stdout


def test_check_cli_succeeds_in_environment_unfit_for_serving(tmp_path: Path) -> None:
    """`APP_ENV=prod pnpm openapi:check`: команда собирает приложение с нейтральными
    настройками, поэтому окружение, с которым сервис не запускается, ей не мешает."""
    result = run_cli(None, tmp_path, environment_unfit_for_serving())

    assert result.returncode == 0, result.stderr
    assert "Контракт API актуален" in result.stdout


def test_export_cli_succeeds_in_environment_unfit_for_serving(tmp_path: Path) -> None:
    """`APP_ENV=prod pnpm openapi:export`: экспорт пишет тот же контракт, что и обычно."""
    path = tmp_path / "openapi.json"

    result = run_cli(EXPORT_CLI, tmp_path, environment_unfit_for_serving(), str(path))

    assert result.returncode == 0, result.stderr
    assert path.read_bytes() == OPENAPI_FILE.read_bytes()


def test_check_cli_exits_non_zero_when_endpoint_changed_without_export(tmp_path: Path) -> None:
    """Сценарий «Эндпоинт изменён без экспорта»: ненулевой код выхода и подсказка."""
    committed = OPENAPI_FILE.read_bytes()

    result = run_cli(CHECK_CLI_WITH_CHANGED_ENDPOINT, tmp_path)

    assert result.returncode != 0
    assert "pnpm openapi:export" in result.stderr
    assert f"{API_PREFIX}/changed-without-export" in result.stderr
    # Проверка только читает файл контракта.
    assert OPENAPI_FILE.read_bytes() == committed
