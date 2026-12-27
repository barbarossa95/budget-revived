"""Тесты `POST /api/auth/dev` — сценарии требований о заглушке входа для разработки."""

import secrets
from collections.abc import AsyncIterator
from typing import Any

import pytest

from app.core.request_limits import MAX_REQUEST_BODY_BYTES
from app.core.security import MAX_TELEGRAM_ID
from app.schemas.auth import BEARER
from tests.helpers import Api, count_users
from tests.telegram import bearer_headers, claims_of, log_in, unique_telegram_id

DEV_PATH = "/api/auth/dev"
ME_PATH = "/api/me"
MISSING_PATH = "/api/auth/no-such-route"
NOT_FOUND_BODY = {"detail": "Not Found"}
TOKEN_KEYS = {"access_token", "token_type", "expires_in", "user"}
JSON_HEADERS = {"Content-Type": "application/json"}

# Заглушка включена только при `APP_ENV=dev` и `DEV_AUTH_ENABLED=true` одновременно.
ENABLED: dict[str, Any] = {"app_env": "dev", "dev_auth_enabled": True}

# Выключенная заглушка: имя случая → настройки. Для `prod` фикстура `api` выставляет
# все обязательные переменные (`CORS_ORIGINS`, `JWT_SECRET`, `TELEGRAM_BOT_TOKEN`),
# иначе lifespan остановил бы приложение до запроса. Ключ — случайный: ключ тестов
# опубликован в исходниках и в `prod` непригоден.
PROD_SETTINGS: dict[str, Any] = {
    "app_env": "prod",
    "dev_auth_enabled": True,
    "jwt_secret": secrets.token_hex(32),
}
DISABLED: list[tuple[str, dict[str, Any]]] = [
    ("dev-without-flag", {"app_env": "dev"}),
    ("test-with-flag", {"app_env": "test", "dev_auth_enabled": True}),
    ("prod-with-flag", PROD_SETTINGS),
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

# Методы, которыми заглушка не пользуется: выключенная заглушка не должна отличаться
# от несуществующего пути и ответом 405 на них.
OTHER_METHODS = ["GET", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]

# Тело, не соответствующее `DevLoginRequest`: имя случая → аргументы `client.post`.
INVALID_BODIES: list[tuple[str, dict[str, Any]]] = [
    ("empty-object", {"json": {}}),
    ("missing-telegram-id", {"json": {"name": "Тест"}}),
    ("zero-telegram-id", {"json": {"telegram_id": 0}}),
    ("negative-telegram-id", {"json": {"telegram_id": -1}}),
    ("telegram-id-not-integer", {"json": {"telegram_id": "abc"}}),
    ("telegram-id-numeric-string", {"json": {"telegram_id": "1"}}),
    ("telegram-id-fractional", {"json": {"telegram_id": 1.5}}),
    ("telegram-id-whole-float", {"json": {"telegram_id": 1.0}}),
    # Логическое значение — не целое число: в «мягком» режиме pydantic превратил бы
    # `true` в `1` и заглушка выдала бы токен пользователя с идентификатором 1.
    ("telegram-id-boolean", {"json": {"telegram_id": True}}),
    # Больше 64-битного целого SQLite: переполнение давало 500 вместо 422.
    ("telegram-id-over-64-bits", {"json": {"telegram_id": 2**64}}),
    ("telegram-id-above-maximum", {"json": {"telegram_id": MAX_TELEGRAM_ID + 1}}),
    ("empty-name", {"json": {"telegram_id": 1, "name": ""}}),
    ("too-long-name", {"json": {"telegram_id": 1, "name": "x" * 256}}),
    # Одиночный суррогат в JSON-строке (`\ud800`) не кодируется в UTF-8, то есть такое имя
    # невозможно сохранить; тело отправляется байтами — сам тестовый клиент не может
    # закодировать такую строку в JSON.
    (
        "lone-surrogate-name",
        {"content": b'{"telegram_id": 1, "name": "\\ud800"}', "headers": JSON_HEADERS},
    ),
]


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


async def test_enabled_stub_accepts_telegram_id_at_maximum(api: Api) -> None:
    """Граница диапазона: наибольшее 64-битное целое — годный идентификатор."""
    async with api(**ENABLED) as (_, client):
        response = await client.post(DEV_PATH, json={"telegram_id": MAX_TELEGRAM_ID})

        assert response.status_code == 200
        assert response.json()["user"]["telegram_id"] == MAX_TELEGRAM_ID


async def test_enabled_stub_without_name_uses_fallback(api: Api) -> None:
    """Сценарий «Имя не задано»: `user.name` — «Пользователь 43»."""
    async with api(**ENABLED) as (_, client):
        response = await client.post(DEV_PATH, json={"telegram_id": 43})

        assert response.status_code == 200
        assert response.json()["user"]["name"] == "Пользователь 43"
        assert response.json()["user"]["telegram_id"] == 43


async def test_stub_and_telegram_login_share_the_user(bot_api: None, api: Api) -> None:
    """Заглушка создаёт или обновляет того же пользователя, что и вход по Telegram:
    тому же `telegram_id` соответствует тот же `id`, ответ — той же формы. Вход идёт по
    настоящей цепочке (создание запроса, подтверждение ботом, получение токена), поэтому
    приложение запущено с опросом сообщений и подменённой сессией Bot API."""
    telegram_id = unique_telegram_id()
    async with api(**ENABLED, telegram_bot_updates="polling") as (app, client):
        via_telegram = await log_in(
            app, client, telegram_id=telegram_id, first_name="Иван", last_name="Петров"
        )
        via_stub = await client.post(
            DEV_PATH, json={"telegram_id": telegram_id, "name": "Иван Петров"}
        )

        assert via_telegram.status_code == 200
        assert via_stub.status_code == 200
        assert via_stub.json()["user"] == via_telegram.json()["user"]
        assert set(via_stub.json()) == set(via_telegram.json()) == TOKEN_KEYS
        me = await client.get(ME_PATH, headers=bearer_headers(via_stub.json()["access_token"]))
        assert me.status_code == 200
        assert me.json() == via_stub.json()["user"]


@pytest.mark.parametrize(
    ("case", "kwargs"), INVALID_BODIES, ids=[case for case, _ in INVALID_BODIES]
)
async def test_enabled_stub_rejects_invalid_body(
    api: Api, case: str, kwargs: dict[str, Any]
) -> None:
    """Сценарии «Идентификатор вне допустимого диапазона» и «Имя, которое нельзя
    сохранить»: включённая заглушка проверяет тело схемой — 422 в стандартной форме
    FastAPI, без токена и без записи в базу."""
    async with api(**ENABLED) as (app, client):
        response = await client.post(DEV_PATH, **kwargs)

        assert response.status_code == 422, case
        assert isinstance(response.json()["detail"], list), case
        assert "access_token" not in response.text, case
        telegram_id = kwargs.get("json", {}).get("telegram_id")
        is_valid_id = (
            isinstance(telegram_id, int)
            and not isinstance(telegram_id, bool)
            and 0 < telegram_id <= MAX_TELEGRAM_ID
        )
        if is_valid_id:
            assert await count_users(app, telegram_id) == 0, case


async def test_unencodable_name_gets_422_with_readable_echo(api: Api) -> None:
    """Имя с одиноким суррогатом не кодируется в UTF-8. Стандартный ответ 422 повторяет
    ввод (`input`) и сам не мог бы закодироваться — запрос получал бы 500. Не кодируемые
    символы эха заменяются на U+FFFD, форма ответа остаётся стандартной."""
    async with api(**ENABLED) as (_, client):
        response = await client.post(
            DEV_PATH, content=b'{"telegram_id": 1, "name": "a\\ud800b"}', headers=JSON_HEADERS
        )

        assert response.status_code == 422
        (error,) = response.json()["detail"]
        assert error["loc"] == ["body", "name"]
        assert error["type"] == "string_unicode"
        assert error["input"] == "a\ufffdb"
        assert set(error) == {"type", "loc", "msg", "input"}


async def test_plain_invalid_body_keeps_standard_422_shape(api: Api) -> None:
    """Для ввода, который кодируется в UTF-8, ответ 422 остаётся штатным ответом FastAPI:
    список ошибок с типом, расположением, сообщением, эхом ввода и контекстом."""
    async with api(**ENABLED) as (_, client):
        response = await client.post(DEV_PATH, json={"telegram_id": 0})

    assert response.status_code == 422
    assert response.json() == {
        "detail": [
            {
                "type": "greater_than",
                "loc": ["body", "telegram_id"],
                "msg": "Input should be greater than 0",
                "input": 0,
                "ctx": {"gt": 0},
            }
        ]
    }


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


@pytest.mark.parametrize(("settings_case", "settings"), DISABLED, ids=[c for c, _ in DISABLED])
@pytest.mark.parametrize("method", OTHER_METHODS)
async def test_disabled_stub_answers_404_to_any_method(
    api: Api, settings_case: str, settings: dict[str, Any], method: str
) -> None:
    """Сценарий «Чужой метод на выключенной заглушке»: `GET`, `PUT`, `DELETE` и любой другой
    метод получают 404 без заголовка `Allow` — как несуществующий путь. При частичном
    совпадении маршрута Starlette ответила бы 405 `Allow: POST`, и по нему выключенную
    заглушку можно было бы отличить от отсутствующего маршрута."""
    async with api(**settings) as (_, client):
        response = await client.request(method, DEV_PATH)
        missing = await client.request(method, MISSING_PATH)

        assert response.status_code == 404, (settings_case, method)
        assert response.content == missing.content, (settings_case, method)
        assert response.headers["content-type"] == missing.headers["content-type"]
        assert "allow" not in response.headers, (settings_case, method)


async def test_enabled_stub_answers_405_to_other_methods(api: Api) -> None:
    """Включённая заглушка — обычный маршрут: чужой метод получает штатный 405 с `Allow: POST`."""
    async with api(**ENABLED) as (_, client):
        response = await client.get(DEV_PATH)

        assert response.status_code == 405
        assert response.headers["allow"] == "POST"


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
    """Сценарий «Лимит действует раньше маршрута» для выключенной заглушки: размер виден
    из `Content-Length`, поэтому 413, а не 404 — тело не читается."""
    body = b'{"telegram_id": 1, "name": "' + b"x" * MAX_REQUEST_BODY_BYTES + b'"}'
    assert len(body) > MAX_REQUEST_BODY_BYTES

    async with api(app_env="dev") as (_, client):
        response = await client.post(DEV_PATH, content=body, headers=JSON_HEADERS)

        assert response.status_code == 413
        assert response.json() == {"detail": "Тело запроса превышает 64 КиБ"}


async def test_streamed_oversized_body_on_disabled_stub_gets_404(api: Api) -> None:
    """Сценарий «Потоковое тело на пути без чтения»: без `Content-Length` предел
    срабатывает только при чтении тела, а выключенная заглушка его не читает — 404,
    а не 413. Слив тела ради 413 позволил бы медленному клиенту удерживать ответ."""

    async def chunks() -> AsyncIterator[bytes]:
        yield b"x" * (MAX_REQUEST_BODY_BYTES + 1)

    async with api(app_env="dev") as (_, client):
        response = await client.post(DEV_PATH, content=chunks(), headers=JSON_HEADERS)

    # Проверка действительно идёт по потоковому пути: длина тела заранее не известна.
    assert "content-length" not in response.request.headers
    assert response.status_code == 404
    assert response.json() == NOT_FOUND_BODY
