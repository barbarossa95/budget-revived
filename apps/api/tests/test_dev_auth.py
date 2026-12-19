"""Тесты `POST /api/auth/dev` — сценарии требований о заглушке входа для разработки."""

from typing import Any

import jwt
import pytest

from app.core.request_limits import MAX_REQUEST_BODY_BYTES
from app.schemas.auth import BEARER
from tests.helpers import TEST_JWT_SECRET, Api, count_users
from tests.telegram import bearer_headers, make_init_data, now, unique_telegram_id

DEV_PATH = "/api/auth/dev"
TELEGRAM_PATH = "/api/auth/telegram"
ME_PATH = "/api/me"
MISSING_PATH = "/api/auth/no-such-route"
NOT_FOUND_BODY = {"detail": "Not Found"}
TOKEN_KEYS = {"access_token", "token_type", "expires_in", "user"}
JSON_HEADERS = {"Content-Type": "application/json"}

# Заглушка включена только при `APP_ENV=dev` и `DEV_AUTH_ENABLED=true` одновременно.
ENABLED: dict[str, Any] = {"app_env": "dev", "dev_auth_enabled": True}

# Выключенная заглушка: имя случая → настройки. Для `prod` фикстура `api` выставляет
# все обязательные переменные (`CORS_ORIGINS`, `JWT_SECRET`, `TELEGRAM_BOT_TOKEN`),
# иначе lifespan остановил бы приложение до запроса.
DISABLED: list[tuple[str, dict[str, Any]]] = [
    ("dev-without-flag", {"app_env": "dev"}),
    ("test-with-flag", {"app_env": "test", "dev_auth_enabled": True}),
    ("prod-with-flag", {"app_env": "prod", "dev_auth_enabled": True}),
]

# Запросы к выключенной заглушке: имя случая → аргументы `client.post`.
STUB_REQUESTS: list[tuple[str, dict[str, Any]]] = [
    ("valid-body", {"json": {"telegram_id": 42, "name": "Тест"}}),
    ("no-body", {}),
    ("invalid-schema", {"json": {"telegram_id": 0}}),
    (
        "broken-json",
        {"content": b'{"telegram_id": 1', "headers": JSON_HEADERS},
    ),
    (
        "foreign-content-type",
        {"content": b'{"telegram_id": 1}', "headers": {"Content-Type": "text/plain"}},
    ),
]

# Тело, не соответствующее `DevLoginRequest`: имя случая → аргументы `client.post`.
INVALID_BODIES: list[tuple[str, dict[str, Any]]] = [
    ("empty-object", {"json": {}}),
    ("missing-telegram-id", {"json": {"name": "Тест"}}),
    ("zero-telegram-id", {"json": {"telegram_id": 0}}),
    ("negative-telegram-id", {"json": {"telegram_id": -1}}),
    ("telegram-id-not-integer", {"json": {"telegram_id": "abc"}}),
    ("telegram-id-fractional", {"json": {"telegram_id": 1.5}}),
    ("empty-name", {"json": {"telegram_id": 1, "name": ""}}),
    ("too-long-name", {"json": {"telegram_id": 1, "name": "x" * 256}}),
]


def claims_of(token: str) -> dict[str, Any]:
    return dict(jwt.decode(token, TEST_JWT_SECRET, algorithms=["HS256"]))


# --- Заглушка включена ---


async def test_enabled_stub_returns_token_usable_for_me(api: Api) -> None:
    """Сценарий «Вход с именем»: 200, `user.name` — «Тест», токен пригоден для `/api/me`."""
    async with api(**ENABLED) as (_, client):
        response = await client.post(DEV_PATH, json={"telegram_id": 42, "name": "Тест"})

        assert response.status_code == 200
        body = response.json()
        assert set(body) == TOKEN_KEYS
        assert body["token_type"] == BEARER
        assert body["user"] == {"id": body["user"]["id"], "name": "Тест", "telegram_id": 42}
        claims = claims_of(body["access_token"])
        assert claims["sub"] == body["user"]["id"]
        assert claims["exp"] - claims["iat"] == body["expires_in"]

        me = await client.get(ME_PATH, headers=bearer_headers(body["access_token"]))

        assert me.status_code == 200
        assert me.json() == body["user"]


async def test_enabled_stub_without_name_uses_fallback(api: Api) -> None:
    """Сценарий «Имя не задано»: `user.name` — «Пользователь 43»."""
    async with api(**ENABLED) as (_, client):
        response = await client.post(DEV_PATH, json={"telegram_id": 43})

        assert response.status_code == 200
        assert response.json()["user"]["name"] == "Пользователь 43"
        assert response.json()["user"]["telegram_id"] == 43


async def test_stub_and_telegram_login_share_the_user(api: Api) -> None:
    """Заглушка создаёт или обновляет того же пользователя, что и вход по Telegram:
    тому же `telegram_id` соответствует тот же `id`, ответ — той же формы."""
    telegram_id = unique_telegram_id()
    async with api(**ENABLED) as (_, client):
        via_telegram = await client.post(
            TELEGRAM_PATH,
            json={
                "init_data": make_init_data(
                    telegram_id=telegram_id, first_name="Иван", last_name="Петров", auth_date=now()
                )
            },
        )
        via_stub = await client.post(
            DEV_PATH, json={"telegram_id": telegram_id, "name": "Иван Петров"}
        )

        assert via_telegram.status_code == 200
        assert via_stub.status_code == 200
        assert via_stub.json()["user"] == via_telegram.json()["user"]
        me = await client.get(ME_PATH, headers=bearer_headers(via_stub.json()["access_token"]))
        assert me.status_code == 200
        assert me.json() == via_stub.json()["user"]


@pytest.mark.parametrize(
    ("case", "kwargs"), INVALID_BODIES, ids=[case for case, _ in INVALID_BODIES]
)
async def test_enabled_stub_rejects_invalid_body(
    api: Api, case: str, kwargs: dict[str, Any]
) -> None:
    """Включённая заглушка проверяет тело схемой: 422 в стандартной форме, без токена."""
    async with api(**ENABLED) as (app, client):
        response = await client.post(DEV_PATH, **kwargs)

        assert response.status_code == 422, case
        assert isinstance(response.json()["detail"], list), case
        assert "access_token" not in response.text, case
        telegram_id = kwargs.get("json", {}).get("telegram_id")
        if isinstance(telegram_id, int) and telegram_id > 0:
            assert await count_users(app, telegram_id) == 0, case


# --- Заглушка выключена ---


@pytest.mark.parametrize(("settings_case", "settings"), DISABLED, ids=[c for c, _ in DISABLED])
@pytest.mark.parametrize(
    ("request_case", "kwargs"), STUB_REQUESTS, ids=[case for case, _ in STUB_REQUESTS]
)
async def test_disabled_stub_is_indistinguishable_from_missing_route(
    api: Api,
    settings_case: str,
    settings: dict[str, Any],
    request_case: str,
    kwargs: dict[str, Any],
) -> None:
    """Сценарии «Выключена в dev», «Включена, но окружение не dev», «Неверное тело
    на выключенной заглушке», «Ответ неотличим от несуществующего маршрута»: любой
    запрос — 404 `{"detail": "Not Found"}`, как у несуществующего пути."""
    async with api(**settings) as (app, client):
        # Приложение работает (для `prod` — с полным набором обязательных настроек).
        assert hasattr(app.state, "database")
        response = await client.post(DEV_PATH, **kwargs)
        missing = await client.post(MISSING_PATH, **kwargs)

        assert response.status_code == 404, (settings_case, request_case)
        assert response.json() == NOT_FOUND_BODY, (settings_case, request_case)
        assert response.content == missing.content, (settings_case, request_case)
        assert response.headers["content-type"] == missing.headers["content-type"]
        assert "access_token" not in response.text


async def test_disabled_stub_issues_no_token_and_creates_no_user(api: Api) -> None:
    """Сценарий «Выключена в dev»: токен не выдаётся ни при каком теле."""
    telegram_id = unique_telegram_id()
    async with api(app_env="dev") as (app, client):
        for kwargs in (
            {"json": {"telegram_id": telegram_id, "name": "Тест"}},
            {"json": {"telegram_id": telegram_id}},
        ):
            response = await client.post(DEV_PATH, **kwargs)

            assert response.status_code == 404
            assert response.json() == NOT_FOUND_BODY

        assert await count_users(app, telegram_id) == 0


async def test_oversized_body_on_disabled_stub_gets_413(api: Api) -> None:
    """Сценарий «Лимит действует раньше маршрута» для выключенной заглушки: 413, а не 404."""
    body = b'{"telegram_id": 1, "name": "' + b"x" * MAX_REQUEST_BODY_BYTES + b'"}'
    assert len(body) > MAX_REQUEST_BODY_BYTES

    async with api(app_env="dev") as (_, client):
        response = await client.post(DEV_PATH, content=body, headers=JSON_HEADERS)

        assert response.status_code == 413
        assert response.json() == {"detail": "Тело запроса превышает 64 КиБ"}
