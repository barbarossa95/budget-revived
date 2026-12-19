import asyncio
import json
import logging
import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import jwt
import pytest
from fastapi import FastAPI

from app.core.config import DEV_JWT_SECRET
from app.core.request_limits import MAX_REQUEST_BODY_BYTES
from app.models.user import MAX_NAME_LENGTH
from app.schemas.auth import BEARER, INIT_DATA_MAX_LENGTH
from tests.helpers import Api, count_users
from tests.telegram import (
    OTHER_BOT_TOKEN,
    bearer_headers,
    claims_of,
    field_values,
    make_init_data,
    now,
    remove_fields,
    replace_field,
    sign_init_data,
    tamper_hash,
    unique_telegram_id,
)

TELEGRAM_PATH = "/api/auth/telegram"
ME_PATH = "/api/me"
UNAUTHORIZED_BODY = {"detail": "Недействительные данные входа Telegram"}
UNAUTHORIZED_CONTENT = json.dumps(
    UNAUTHORIZED_BODY, ensure_ascii=False, separators=(",", ":")
).encode()
TOKEN_KEYS = {"access_token", "token_type", "expires_in", "user"}
DEFAULT_EXPIRES_SECONDS = 604800
DEFAULT_MAX_AGE_SECONDS = 86400
JSON_HEADERS = {"Content-Type": "application/json"}


async def log_in(client: httpx.AsyncClient, **init_data: Any) -> httpx.Response:
    """Вход с подписанными данными; по умолчанию новый пользователь и `auth_date` — сейчас."""
    init_data.setdefault("telegram_id", unique_telegram_id())
    init_data.setdefault("auth_date", now())
    return await client.post(TELEGRAM_PATH, json={"init_data": make_init_data(**init_data)})


# --- Действительный вход ---


async def test_login_returns_token_and_user_without_authorization(
    client: httpx.AsyncClient,
) -> None:
    """Сценарии «Действительные данные» и «Эндпоинт доступен без токена»."""
    telegram_id = unique_telegram_id()

    response = await log_in(client, telegram_id=telegram_id, first_name="Иван", last_name="Петров")

    assert response.status_code == 200
    assert "www-authenticate" not in response.headers
    body = response.json()
    assert set(body) == TOKEN_KEYS
    assert body["token_type"] == BEARER
    assert isinstance(body["access_token"], str)
    assert body["access_token"]
    assert body["expires_in"] == DEFAULT_EXPIRES_SECONDS
    assert set(body["user"]) == {"id", "name", "telegram_id"}
    # Сценарий «Первый вход»: имя из `first_name` и `last_name`, `id` — строка UUID.
    assert body["user"]["name"] == "Иван Петров"
    assert body["user"]["telegram_id"] == telegram_id
    assert uuid.UUID(body["user"]["id"])
    # Вход публичный: посторонний заголовок `Authorization` не мешает и не требуется.
    again = await client.post(
        TELEGRAM_PATH,
        json={"init_data": make_init_data(telegram_id=telegram_id, auth_date=now())},
        headers={"Authorization": "Bearer not-a-token"},
    )
    assert again.status_code == 200
    assert "www-authenticate" not in again.headers


async def test_login_without_last_name_uses_first_name_only(client: httpx.AsyncClient) -> None:
    """Сценарий «Нет фамилии»."""
    response = await log_in(client, first_name="Иван")

    assert response.status_code == 200
    assert response.json()["user"]["name"] == "Иван"


async def test_long_name_is_truncated_to_column_width(
    client: httpx.AsyncClient,
) -> None:
    """Сценарий «Длинное имя»: имя из данных Telegram длиннее 255 символов усекается
    до 255 — по кодовым точкам (кириллица занимает два байта в UTF-8); ответ входа и
    `GET /api/me` показывают одно и то же усечённое имя."""
    telegram_id = unique_telegram_id()
    first_name, last_name = "Я" * 200, "ю" * 200

    response = await log_in(
        client, telegram_id=telegram_id, first_name=first_name, last_name=last_name
    )
    expected_name = f"{first_name} {last_name}"[:MAX_NAME_LENGTH]

    assert response.status_code == 200
    assert response.json()["user"]["name"] == expected_name
    assert len(expected_name) == MAX_NAME_LENGTH
    me = await client.get(ME_PATH, headers=bearer_headers(response.json()["access_token"]))
    assert me.status_code == 200
    assert me.json()["name"] == expected_name


@pytest.mark.parametrize("telegram_id", [2**32, 2**32 + 12345, 2**52 - 1])
async def test_large_telegram_id_is_kept_exactly(
    client: httpx.AsyncClient, telegram_id: int
) -> None:
    """Сценарий «Большой идентификатор»: `telegram_id` больше 2^32 возвращается тем же числом."""
    response = await log_in(client, telegram_id=telegram_id)

    assert response.status_code == 200
    assert response.json()["user"]["telegram_id"] == telegram_id


async def test_me_returns_the_user_of_the_login_response(client: httpx.AsyncClient) -> None:
    """Сценарий «Действительный токен» требования о текущем пользователе."""
    login = await log_in(client, first_name="Иван", last_name="Петров")
    token = login.json()["access_token"]

    response = await client.get(ME_PATH, headers=bearer_headers(token))

    assert response.status_code == 200
    assert response.json() == login.json()["user"]


async def test_without_jwt_secret_tokens_are_signed_with_development_key(
    api: Api,
) -> None:
    """Сценарий «dev без секрета»: без `JWT_SECRET` и без токена бота токены подписываются
    встроенным ключом разработки и принимаются защищённым маршрутом. Выдать такой токен
    может только заглушка входа: без токена бота вход через Telegram закрыт, а с токеном
    бота сервис без секрета не запускается (см. tests/test_config.py)."""
    async with api(
        app_env="dev", dev_auth_enabled=True, jwt_secret=None, telegram_bot_token=None
    ) as (_, client):
        telegram_id = unique_telegram_id()
        login = await client.post("/api/auth/dev", json={"telegram_id": telegram_id})
        token = login.json()["access_token"]

        assert login.status_code == 200
        assert claims_of(token, DEV_JWT_SECRET)["sub"] == login.json()["user"]["id"]
        with pytest.raises(jwt.InvalidSignatureError):
            claims_of(token)
        assert (await client.get(ME_PATH, headers=bearer_headers(token))).status_code == 200


async def test_token_claims_follow_settings(api: Api) -> None:
    """Сценарии «Утверждения токена» и «Срок действия настраивается»: токен проверяется
    секретом сервиса, `sub` равен `user.id`, `exp − iat` равен `expires_in`."""
    for expires_seconds in (DEFAULT_EXPIRES_SECONDS, 3600):
        async with api(jwt_expires_seconds=expires_seconds) as (_, client):
            body = (await log_in(client)).json()
            claims = claims_of(body["access_token"])

            assert jwt.get_unverified_header(body["access_token"])["alg"] == "HS256"
            assert claims["sub"] == body["user"]["id"]
            assert claims["exp"] - claims["iat"] == body["expires_in"] == expires_seconds


# --- Повторный и одновременный вход ---


async def test_repeated_login_updates_name_and_keeps_id(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Имя изменилось в Telegram»: тот же `id`, новое имя, один пользователь."""
    telegram_id = unique_telegram_id()
    first = await log_in(client, telegram_id=telegram_id, first_name="Иван", last_name="Петров")
    second = await log_in(client, telegram_id=telegram_id, first_name="Иван", last_name="Сидоров")

    assert second.json()["user"]["id"] == first.json()["user"]["id"]
    assert second.json()["user"]["name"] == "Иван Сидоров"
    assert await count_users(app, telegram_id) == 1


async def test_parallel_first_logins_create_a_single_user(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Параллельные входы»: все ответы 200 с одним `user.id`, в базе одна строка."""
    telegram_id = unique_telegram_id()

    responses = await asyncio.gather(
        *(log_in(client, telegram_id=telegram_id, first_name=f"Имя {index}") for index in range(12))
    )

    assert [response.status_code for response in responses] == [200] * 12
    assert len({response.json()["user"]["id"] for response in responses}) == 1
    assert await count_users(app, telegram_id) == 1


# --- Отклонённые данные ---


def rejected_init_data() -> dict[str, str]:
    """Подписанные данные, которые вход обязан отклонить: имя случая → `init_data`."""
    telegram_id = unique_telegram_id()
    fresh = make_init_data(telegram_id=telegram_id, auth_date=now())
    (user,) = field_values(fresh, "user")
    query_id = field_values(fresh, "query_id")[0]
    return {
        "tampered-hash": tamper_hash(fresh),
        "changed-field": replace_field(fresh, "auth_date", str(now() + 1)),
        "changed-user": replace_field(fresh, "user", '{"id":1,"first_name":"Самозванец"}'),
        "missing-hash": remove_fields(fresh, "hash"),
        "another-bot": make_init_data(
            telegram_id=telegram_id, auth_date=now(), bot_token=OTHER_BOT_TOKEN
        ),
        f"stale-{DEFAULT_MAX_AGE_SECONDS}": make_init_data(
            telegram_id=telegram_id, auth_date=now() - DEFAULT_MAX_AGE_SECONDS - 1
        ),
        "missing-auth-date": sign_init_data({"query_id": query_id, "user": user}),
        # Цифр больше, чем в Unix-времени (13): преобразование такой строки в целое
        # ограничено в Python 4300 цифрами и без проверки давало 500.
        "overlong-auth-date": make_init_data(
            telegram_id=telegram_id, auth_date=now(), extra_fields={"auth_date": "9" * 5000}
        ),
        "missing-user": sign_init_data({"query_id": query_id, "auth_date": str(now())}),
        "user-not-json": make_init_data(telegram_id=telegram_id, auth_date=now(), user="not json"),
        "user-without-id": make_init_data(
            telegram_id=telegram_id, auth_date=now(), user='{"first_name":"Иван"}'
        ),
        "user-id-is-string": make_init_data(
            telegram_id=telegram_id, auth_date=now(), user='{"id":"123","first_name":"Иван"}'
        ),
        "user-id-is-bool": make_init_data(
            telegram_id=telegram_id, auth_date=now(), user='{"id":true,"first_name":"Иван"}'
        ),
    }


# Набор собирается один раз — при импорте модуля: им пользуются и параметризация, и тесты.
REJECTED_INIT_DATA = rejected_init_data()


@pytest.mark.parametrize("case", REJECTED_INIT_DATA)
async def test_unsuitable_data_is_rejected_with_401(client: httpx.AsyncClient, case: str) -> None:
    """Сценарии «Подделанный hash», «Изменено поле при прежнем hash», «hash отсутствует»,
    «Данные подписаны токеном другого бота», «Данные устарели», «auth_date отсутствует»,
    «auth_date непригоден», «user отсутствует», «user не является JSON-объектом»,
    «id пользователя непригоден»."""
    init_data = REJECTED_INIT_DATA[case]

    response = await client.post(TELEGRAM_PATH, json={"init_data": init_data})

    assert response.status_code == 401, case
    assert response.json() == UNAUTHORIZED_BODY, case
    assert response.content == UNAUTHORIZED_CONTENT, case
    assert "www-authenticate" not in response.headers, case


async def test_all_refusals_have_byte_identical_bodies(client: httpx.AsyncClient) -> None:
    """Сценарий «Разные причины — одинаковый ответ»."""
    responses = [
        await client.post(TELEGRAM_PATH, json={"init_data": init_data})
        for init_data in REJECTED_INIT_DATA.values()
    ]

    assert {response.content for response in responses} == {UNAUTHORIZED_CONTENT}


async def test_rejected_data_creates_no_user(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Отказ ничего не пишет в базу: пользователь появляется только после проверки подписи."""
    telegram_id = unique_telegram_id()
    forged = make_init_data(telegram_id=telegram_id, auth_date=now(), bot_token=OTHER_BOT_TOKEN)

    response = await client.post(TELEGRAM_PATH, json={"init_data": forged})

    assert response.status_code == 401
    assert await count_users(app, telegram_id) == 0


async def test_stale_data_depends_on_configured_age_limit(api: Api) -> None:
    """Сценарий «Предел настраивается»: данные старше 300 секунд отклоняются с пределом
    300 секунд и принимаются с пределом по умолчанию."""
    auth_date = now() - 301

    async with api(telegram_init_data_max_age_seconds=300) as (_, client):
        response = await log_in(client, auth_date=auth_date)
        assert response.status_code == 401
        assert response.json() == UNAUTHORIZED_BODY

    async with api() as (_, client):
        response = await log_in(client, auth_date=auth_date)
        assert response.status_code == 200


async def test_login_is_closed_without_bot_token(api: Api) -> None:
    """Сценарий «Токен бота не настроен вне prod»: верные данные отклоняются, токен не выдаётся."""
    async with api(telegram_bot_token=None) as (app, client):
        telegram_id = unique_telegram_id()

        response = await log_in(client, telegram_id=telegram_id)

        assert response.status_code == 401
        assert response.json() == UNAUTHORIZED_BODY
        assert await count_users(app, telegram_id) == 0


async def test_rejection_is_logged_with_reason_code_only(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """Отказ данных — одна строка INFO с кодом причины; отсутствие токена бота — ERROR."""
    with caplog.at_level(logging.INFO, logger="app.api.auth"):
        await client.post(TELEGRAM_PATH, json={"init_data": REJECTED_INIT_DATA["tampered-hash"]})
        await client.post(
            TELEGRAM_PATH, json={"init_data": REJECTED_INIT_DATA["overlong-auth-date"]}
        )

    records = [record for record in caplog.records if record.name == "app.api.auth"]
    assert [record.levelno for record in records] == [logging.INFO, logging.INFO]
    assert [record.getMessage() for record in records] == [
        "Данные входа Telegram отклонены: invalid_signature",
        "Данные входа Telegram отклонены: invalid_auth_date",
    ]


async def test_missing_bot_token_is_logged_as_error(
    api: Api, caplog: pytest.LogCaptureFixture
) -> None:
    async with api(telegram_bot_token=None) as (_, client):
        with caplog.at_level(logging.INFO, logger="app.api.auth"):
            await log_in(client)

    records = [record for record in caplog.records if record.name == "app.api.auth"]
    assert [record.levelno for record in records] == [logging.ERROR]
    assert "TELEGRAM_BOT_TOKEN не задан" in records[0].getMessage()


# --- Синтаксически неверное тело ---


def echo_body(total_bytes: int) -> bytes:
    """JSON `{"init_data": "…"}` ровно `total_bytes` байт."""
    overhead = len(b'{"init_data":""}')
    body = json.dumps({"init_data": "x" * (total_bytes - overhead)}, separators=(",", ":"))
    assert len(body.encode()) == total_bytes
    return body.encode()


UNUSABLE_BODIES: list[tuple[str, dict[str, Any]]] = [
    ("missing-init-data", {"json": {}}),
    ("empty-init-data", {"json": {"init_data": ""}}),
    ("too-long-init-data", {"json": {"init_data": "x" * (INIT_DATA_MAX_LENGTH + 1)}}),
    ("init-data-not-a-string", {"json": {"init_data": 123}}),
    ("body-not-an-object", {"json": ["user=%7B%7D"]}),
    ("not-json", {"content": b"user=%7B%7D", "headers": {"Content-Type": "application/json"}}),
    (
        "foreign-content-type",
        {"content": b'{"init_data": "user=%7B%7D"}', "headers": {"Content-Type": "text/plain"}},
    ),
]


@pytest.mark.parametrize(
    ("case", "kwargs"), UNUSABLE_BODIES, ids=[case for case, _ in UNUSABLE_BODIES]
)
async def test_unusable_body_gets_422(
    client: httpx.AsyncClient, case: str, kwargs: dict[str, Any]
) -> None:
    """Сценарии «Поле init_data отсутствует», «init_data слишком длинная», «Тело — не JSON»
    и остальные несоответствия схеме: стандартная форма ошибок валидации FastAPI."""
    response = await client.post(TELEGRAM_PATH, **kwargs)

    assert response.status_code == 422, case
    assert isinstance(response.json()["detail"], list), case
    assert "www-authenticate" not in response.headers, case


async def test_init_data_at_length_limit_is_accepted(client: httpx.AsyncClient) -> None:
    """`init_data` ровно 8192 символов с верной подписью проходит проверку схемы."""
    telegram_id = unique_telegram_id()

    def padded(padding_length: int) -> str:
        return make_init_data(
            telegram_id=telegram_id,
            first_name="Иван",
            last_name="Петров",
            auth_date=now(),
            extra_fields={"signature": "s" * padding_length},
        )

    init_data = padded(INIT_DATA_MAX_LENGTH - len(padded(0)))

    assert len(init_data) == INIT_DATA_MAX_LENGTH
    response = await client.post(TELEGRAM_PATH, json={"init_data": init_data})
    assert response.status_code == 200
    assert response.json()["user"]["name"] == "Иван Петров"
    assert response.json()["user"]["telegram_id"] == telegram_id


# --- Лимит тела ---


@pytest.mark.parametrize("streamed", [False, True], ids=["content-length", "streamed"])
async def test_body_over_limit_gets_413_before_validation(
    client: httpx.AsyncClient, streamed: bool
) -> None:
    """Сценарий «Тело больше лимита»: 64 КиБ + 1 байт → 413 с проектной формой ошибки."""

    async def chunks() -> AsyncIterator[bytes]:
        yield echo_body(MAX_REQUEST_BODY_BYTES + 1)

    content: Any = chunks() if streamed else echo_body(MAX_REQUEST_BODY_BYTES + 1)
    response = await client.post(TELEGRAM_PATH, content=content, headers=JSON_HEADERS)

    # Потоковый путь действительно без `Content-Length`: размер тела заранее не известен.
    assert ("content-length" in response.request.headers) is not streamed
    assert response.status_code == 413
    assert response.json() == {"detail": "Тело запроса превышает 64 КиБ"}


async def test_body_exactly_at_limit_is_not_too_large(client: httpx.AsyncClient) -> None:
    """Сценарий «Тело в пределах лимита»: ровно 64 КиБ обрабатывается обычным порядком —
    здесь отклоняется схемой (422), а не лимитом."""
    response = await client.post(
        TELEGRAM_PATH, content=echo_body(MAX_REQUEST_BODY_BYTES), headers=JSON_HEADERS
    )

    assert response.status_code == 422
