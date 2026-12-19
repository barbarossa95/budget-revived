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
from app.api.auth import INVALID_INIT_DATA_DETAIL
from app.api.deps import UNAUTHORIZED_DETAIL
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
from app.main import APP_TITLE, create_app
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

    assert identifiers == ["getHealth", "postAuthTelegram", "postAuthDev", "getMe"]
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

# Путь → (метод, operationId, схема тела запроса или `None`).
AUTH_OPERATIONS = {
    "/api/auth/telegram": ("post", "postAuthTelegram", "TelegramLoginRequest"),
    "/api/auth/dev": ("post", "postAuthDev", "DevLoginRequest"),
    "/api/me": ("get", "getMe", None),
}
ERROR_SCHEMA = {"$ref": "#/components/schemas/ErrorResponse"}
LOGIN_PATHS = ["/api/auth/telegram", "/api/auth/dev"]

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
    """Сценарий «Файл контракта актуален»: три новые операции с заданными `operationId`,
    схемами тела запроса и ответа."""
    contract = committed_contract()

    for path, (method, operation_id, request_schema) in AUTH_OPERATIONS.items():
        operation = operation_of(contract, path, method)
        assert operation["operationId"] == operation_id, path
        if request_schema is None:
            assert "requestBody" not in operation, path
        else:
            assert json_schema_of(operation["requestBody"]) == {
                "$ref": f"#/components/schemas/{request_schema}"
            }, path
        assert operation["responses"]["200"]["description"] == "Successful Response", path


def test_contract_contains_authentication_schemas() -> None:
    """Схемы запроса и ответа аутентификации: состав полей, обязательность и пределы."""
    contract = committed_contract()

    assert set(schema_of(contract, "TelegramLoginRequest")["properties"]) == {"init_data"}
    assert schema_of(contract, "TelegramLoginRequest")["required"] == ["init_data"]
    assert schema_of(contract, "TelegramLoginRequest")["properties"]["init_data"] == {
        "type": "string",
        "minLength": 1,
        "maxLength": 8192,
        "title": "Init Data",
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
        ("/api/auth/telegram", "401", INVALID_INIT_DATA_DETAIL),
        ("/api/me", "401", UNAUTHORIZED_DETAIL),
        (
            "/api/auth/dev",
            "404",
            "Заглушка выключена: включена только при APP_ENV=dev и DEV_AUTH_ENABLED=true",
        ),
        ("/api/auth/telegram", "413", REQUEST_TOO_LARGE_DETAIL),
        ("/api/auth/dev", "413", REQUEST_TOO_LARGE_DETAIL),
    ],
)
def test_error_responses_are_documented_with_project_error_model(
    path: str, code: str, description: str
) -> None:
    """Коды 401 (вход и `/me`), 404 (заглушка) и 413 (оба POST) описаны с моделью ошибки."""
    method, _, _ = AUTH_OPERATIONS[path]
    response = operation_of(committed_contract(), path, method)["responses"][code]

    assert response["description"] == description
    assert json_schema_of(response) == ERROR_SCHEMA


def test_security_scheme_is_declared_once_and_only_for_protected_routes() -> None:
    """Сценарий «Схема в контракте»: `GET /api/me` объявляет схему `HTTPBearer`, операции
    входа обходятся без авторизации; схема безопасности в контракте ровно одна."""
    contract = committed_contract()

    assert contract["components"]["securitySchemes"] == {
        "HTTPBearer": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}
    }
    for path, (method, _, _) in AUTH_OPERATIONS.items():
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
    assert protected == ["getMe"]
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
