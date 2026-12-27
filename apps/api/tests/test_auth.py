"""Тесты входа через Telegram: запрос на вход, получение токена по запросу, однократность
выдачи, имя и идентификатор пользователя, отказы (одинаковый 410, 503 без бота, 422) и
лимит тела."""

import asyncio
import json
import logging
import re
import uuid
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from typing import Any

import httpx
import jwt
import pytest
from aiogram import Dispatcher
from fastapi import FastAPI
from sqlalchemy import func, select, update

from app.core.config import DEV_JWT_SECRET
from app.core.request_limits import MAX_REQUEST_BODY_BYTES
from app.core.tokens import TOKEN_HASH_LENGTH, TOKEN_PATTERN, generate_token, hash_token
from app.models.base import utc_now
from app.models.telegram_login_request import (
    ApproveOutcome,
    LoginRequest,
    LoginRequestStatus,
)
from app.models.user import MAX_NAME_LENGTH
from app.schemas.auth import BEARER
from tests.bot import TEST_BOT_USERNAME, wait_bot_ready
from tests.helpers import Api, app_session, count_users, rendered_log
from tests.telegram import (
    IVAN_ID,
    POLL_PATH,
    TELEGRAM_PATH,
    approve_login,
    bearer_headers,
    claim_login,
    claims_of,
    create_login_request,
    log_in,
    unique_telegram_id,
)

ME_PATH = "/api/me"
TOKEN_KEYS = {"access_token", "token_type", "expires_in", "user"}
REQUEST_KEYS = {"login_token", "secret", "deep_link", "expires_in"}
DEFAULT_TTL_SECONDS = 300
DEFAULT_EXPIRES_SECONDS = 604800
TOO_LARGE_BODY = {"detail": "Тело запроса превышает 64 КиБ"}
GONE_BODY = {"detail": "Запрос на вход истёк или неизвестен"}
UNAVAILABLE_BODY = {"detail": "Вход через Telegram недоступен"}
JSON_HEADERS = {"Content-Type": "application/json"}
HEX_DIGEST = re.compile(r"[0-9a-f]{64}")


async def count_requests(app: FastAPI) -> int:
    """Число запросов на вход в базе приложения."""
    async with app_session(app) as session:
        statement = select(func.count()).select_from(LoginRequest)
        return (await session.execute(statement)).scalar_one()


async def stored_values(app: FastAPI, token: str) -> dict[str, object] | None:
    """Значения всех колонок строки запроса по открытому токену; `None` — строки нет."""
    async with app_session(app) as session:
        statement = select(LoginRequest).where(LoginRequest.token_hash == hash_token(token))
        row = (await session.execute(statement)).scalars().first()
        if row is None:
            return None
        return {column.name: getattr(row, column.name) for column in LoginRequest.__table__.columns}


async def expire_request(app: FastAPI, token: str) -> None:
    """Двигает срок действия запроса в прошлое — как будто время вышло."""
    async with app_session(app) as session:
        statement = (
            update(LoginRequest)
            .where(LoginRequest.token_hash == hash_token(token))
            .values(expires_at=utc_now() - timedelta(seconds=1))
        )
        await session.execute(statement)
        await session.commit()


async def approve_for(app: FastAPI, token: str, telegram_id: int = IVAN_ID) -> None:
    """Подтверждает запрос аккаунтом и проверяет исход."""
    outcome = await approve_login(app, token, telegram_id=telegram_id)
    assert outcome is ApproveOutcome.APPROVED


async def claim(client: httpx.AsyncClient, created: dict[str, Any]) -> httpx.Response:
    """Опрос по данным ответа создания запроса."""
    return await claim_login(client, created["login_token"], created["secret"])


def padded_body(path: str, total_bytes: int) -> bytes:
    """JSON-тело ровно `total_bytes` байт: у опроса — действительные токен и секрет
    и поле-заполнитель, у создания — только заполнитель (это тело маршрут не читает)."""
    body: dict[str, Any] = (
        {"login_token": "t" * 43, "secret": "s" * 43} if path == POLL_PATH else {}
    )
    overhead = len(json.dumps({**body, "padding": ""}, separators=(",", ":")).encode())
    body["padding"] = "x" * (total_bytes - overhead)
    encoded = json.dumps(body, separators=(",", ":")).encode()
    assert len(encoded) == total_bytes
    return encoded


# --- Запрос на вход ---


async def test_login_request_returns_tokens_and_link_without_authorization(
    bot_api: None, api: Api
) -> None:
    """Сценарии «Создание запроса», «Запросы не повторяются» и «Открытых значений в базе
    нет»: статус 200 без `WWW-Authenticate`, токен и секрет — разные строки по шаблону,
    ссылка ведёт к боту с токеном запроса, в базе — только дайджесты."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        first = await create_login_request(client)
        second = await create_login_request(client)
        values = await stored_values(app, first.json()["login_token"])

    for response in (first, second):
        assert response.status_code == 200
        assert "www-authenticate" not in response.headers
        body = response.json()
        assert set(body) == REQUEST_KEYS
        assert re.fullmatch(TOKEN_PATTERN, body["login_token"])
        assert re.fullmatch(TOKEN_PATTERN, body["secret"])
        assert body["login_token"] != body["secret"]
        assert body["deep_link"] == (
            f"https://t.me/{TEST_BOT_USERNAME}?start={body['login_token']}"
        )
        assert isinstance(body["expires_in"], int) and body["expires_in"] > 0
    assert first.json()["login_token"] != second.json()["login_token"]
    assert first.json()["secret"] != second.json()["secret"]

    token, secret = first.json()["login_token"], first.json()["secret"]
    assert values is not None
    for column, value in values.items():
        assert token not in str(value), column
        assert secret not in str(value), column
    assert values["token_hash"] == hash_token(token)
    assert values["secret_hash"] == hash_token(secret)
    for column in ("token_hash", "secret_hash"):
        assert HEX_DIGEST.fullmatch(str(values[column]))
        assert len(str(values[column])) == TOKEN_HASH_LENGTH
    assert values["status"] == LoginRequestStatus.PENDING


async def test_twenty_five_requests_give_fifty_distinct_values(bot_api: None, api: Api) -> None:
    """Сценарий «Формат и уникальность»: 25 запросов — 50 различных значений по шаблону."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        bodies = [(await create_login_request(client)).json() for _ in range(25)]

    values = [value for body in bodies for value in (body["login_token"], body["secret"])]
    assert all(re.fullmatch(TOKEN_PATTERN, value) for value in values)
    assert len(set(values)) == len(values) == 50


async def test_stray_authorization_header_does_not_interfere(bot_api: None, api: Api) -> None:
    """Вход публичный: посторонний заголовок `Authorization` не мешает и не требуется."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        response = await client.post(TELEGRAM_PATH, headers={"Authorization": "Bearer not-a-token"})

    assert response.status_code == 200
    assert "www-authenticate" not in response.headers


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [({}, DEFAULT_TTL_SECONDS), ({"telegram_login_request_ttl_seconds": 60}, 60)],
    ids=["default", "configured"],
)
async def test_request_lifetime_follows_settings(
    bot_api: None, api: Api, overrides: dict[str, Any], expected: int
) -> None:
    """Сценарии «Срок по умолчанию» и «Срок настраивается»: `expires_in` равен настрою, а срок
    строки запроса отсчитан от момента создания."""
    async with api(telegram_bot_updates="polling", **overrides) as (app, client):
        await wait_bot_ready(app)
        response = await create_login_request(client)
        values = await stored_values(app, response.json()["login_token"])

    assert response.status_code == 200
    assert response.json()["expires_in"] == expected
    assert values is not None
    created_at, expires_at = values["created_at"], values["expires_at"]
    assert isinstance(created_at, datetime) and isinstance(expires_at, datetime)
    assert expires_at - created_at == timedelta(seconds=expected)


@pytest.mark.parametrize(
    "overrides",
    [{"telegram_bot_updates": "off"}, {"telegram_bot_token": None}],
    ids=["updates-off", "no-bot-token"],
)
async def test_login_unavailable_without_a_polling_bot(api: Api, overrides: dict[str, Any]) -> None:
    """Сценарии «Бот не принимает сообщения» и «Токен бота не настроен вне prod»: 503
    с проектным телом; запрос не создан, токен не выдан."""
    async with api(**overrides) as (app, client):
        before = await count_requests(app)
        response = await create_login_request(client)
        after = await count_requests(app)

    assert response.status_code == 503
    assert response.json() == UNAVAILABLE_BODY
    assert "www-authenticate" not in response.headers
    assert after == before


async def test_login_unavailable_when_polling_stopped_with_error(
    bot_api: None, api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Сценарий «Остановлен после ошибки»: задача опроса завершилась ошибкой — вход
    отвечает 503, запрос не создаётся."""

    async def broken(self: Dispatcher, *bots: Any, **kwargs: Any) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(Dispatcher, "start_polling", broken)
    async with api(telegram_bot_updates="polling") as (app, client):
        await asyncio.sleep(0.05)
        runtime = app.state.bot_runtime
        assert runtime.ready is False
        before = await count_requests(app)
        response = await create_login_request(client)
        after = await count_requests(app)

    assert response.status_code == 503
    assert response.json() == UNAVAILABLE_BODY
    assert after == before


# --- Получение токена по запросу ---


async def test_poll_waits_for_confirmation_then_issues_token(bot_api: None, api: Api) -> None:
    """Сценарии «Ожидание подтверждения» и «Подтверждён»: 202 с `pending`, пока бот не
    подтвердил; после — 200 с токеном, пригодным для `GET /api/me`."""
    telegram_id = unique_telegram_id()
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        created = (await create_login_request(client)).json()
        pending = await claim(client, created)
        users_before = await count_users(app, telegram_id)
        await approve_for(app, created["login_token"], telegram_id)
        confirmed = await claim(client, created)
        me = await client.get(ME_PATH, headers=bearer_headers(confirmed.json()["access_token"]))

    assert pending.status_code == 202
    assert pending.json() == {"status": "pending"}
    assert "www-authenticate" not in pending.headers
    assert users_before == 0
    assert confirmed.status_code == 200
    assert "www-authenticate" not in confirmed.headers
    body = confirmed.json()
    assert set(body) == TOKEN_KEYS
    assert body["token_type"] == BEARER
    assert isinstance(body["access_token"], str) and body["access_token"]
    assert isinstance(body["expires_in"], int) and body["expires_in"] > 0
    assert body["user"]["telegram_id"] == telegram_id
    assert body["user"]["name"] == "Иван Петров"
    uuid.UUID(body["user"]["id"])
    assert me.status_code == 200
    assert me.json() == body["user"]


async def test_poll_ignores_stray_authorization_header(bot_api: None, api: Api) -> None:
    """Сценарий «Доступен без токена доступа»: посторонний `Authorization` не мешает."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        created = (await create_login_request(client)).json()
        plain = await claim(client, created)
        stray = await client.post(
            POLL_PATH,
            json={"login_token": created["login_token"], "secret": created["secret"]},
            headers={"Authorization": "Bearer not-a-token"},
        )

    assert plain.status_code == stray.status_code == 202
    assert stray.json() == plain.json()
    assert "www-authenticate" not in stray.headers


async def test_token_is_issued_once_per_request(bot_api: None, api: Api) -> None:
    """Сценарий «Повторный запрос»: после выдачи токена запрос использован — 410, нового
    токена нет."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        created = (await create_login_request(client)).json()
        await approve_for(app, created["login_token"])
        first = await claim(client, created)
        again = await claim(client, created)
        values = await stored_values(app, created["login_token"])

    assert first.status_code == 200
    assert again.status_code == 410
    assert again.json() == GONE_BODY
    assert "access_token" not in again.text
    assert values is not None
    assert values["status"] == LoginRequestStatus.USED


async def test_wrong_secret_is_gone_and_request_stays_approved(bot_api: None, api: Api) -> None:
    """Сценарий «Неверный секрет»: 410, токен не выдан, запрос остаётся подтверждённым."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        created = (await create_login_request(client)).json()
        await approve_for(app, created["login_token"])
        response = await claim_login(client, created["login_token"], generate_token())
        values = await stored_values(app, created["login_token"])

    assert response.status_code == 410
    assert response.json() == GONE_BODY
    assert values is not None
    assert (values["status"], values["used_at"]) == (LoginRequestStatus.APPROVED, None)


@pytest.mark.parametrize("approved", [False, True], ids=["pending", "approved"])
async def test_unknown_token_gets_the_same_gone_response(
    bot_api: None, api: Api, approved: bool
) -> None:
    """Сценарии «Неизвестный токен», «Разные причины — одинаковый ответ» и «Токены в
    отказе»: тело 410 побайтно то же, что при неверном секрете ожидающего и подтверждённого
    запроса, и без токенов — по ответу нельзя узнать, существует ли запрос."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        created = (await create_login_request(client)).json()
        if approved:
            await approve_for(app, created["login_token"])
        wrong_secret = await claim_login(client, created["login_token"], generate_token())
        unknown = await claim_login(client, generate_token(), created["secret"])

    assert unknown.status_code == wrong_secret.status_code == 410
    assert unknown.content == wrong_secret.content
    assert unknown.json() == GONE_BODY
    for value in (created["login_token"], created["secret"]):
        assert value not in unknown.text
    assert "www-authenticate" not in unknown.headers


async def test_expired_request_gives_no_token(bot_api: None, api: Api) -> None:
    """Сценарий «Истёкший запрос не отдаёт токен»: подтверждённый до истечения запрос после
    истечения срока отвечает 410, пользователь не создан."""
    telegram_id = unique_telegram_id()
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        created = (await create_login_request(client)).json()
        await approve_for(app, created["login_token"], telegram_id)
        await expire_request(app, created["login_token"])
        response = await claim(client, created)
        users = await count_users(app, telegram_id)

    assert response.status_code == 410
    assert response.json() == GONE_BODY
    assert users == 0


async def test_parallel_claims_of_one_request_issue_one_token(bot_api: None, api: Api) -> None:
    """Сценарий «Параллельные запросы»: десять одновременных опросов по подтверждённому
    запросу — ровно один 200, остальные 410; выдан один токен, пользователь создан один."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        telegram_id = unique_telegram_id()
        created = (await create_login_request(client)).json()
        await approve_for(app, created["login_token"], telegram_id)
        responses = await asyncio.gather(*(claim(client, created) for _ in range(10)))
        users = await count_users(app, telegram_id)

    assert sorted(response.status_code for response in responses) == [200, *([410] * 9)]
    assert len([response for response in responses if response.status_code == 200]) == 1
    assert users == 1


def unusable_poll_bodies() -> list[tuple[str, dict[str, Any]]]:
    """Тела опроса, не проходящие схему: имя случая → аргументы `client.post`."""
    return [
        ("empty-object", {"json": {}}),
        ("short-token", {"json": {"login_token": "t" * 42, "secret": "s" * 43}}),
        ("long-secret", {"json": {"login_token": "t" * 43, "secret": "s" * 44}}),
        ("foreign-character", {"json": {"login_token": "t" * 42 + "!", "secret": "s" * 43}}),
        ("trailing-newline", {"json": {"login_token": "t" * 43 + "\n", "secret": "s" * 43}}),
        ("not-strings", {"json": {"login_token": 1, "secret": 2}}),
        ("body-not-an-object", {"json": ["t" * 43]}),
        ("not-json", {"content": b"login_token=t", "headers": JSON_HEADERS}),
    ]


@pytest.mark.parametrize(
    ("case", "kwargs"),
    unusable_poll_bodies(),
    ids=[case for case, _ in unusable_poll_bodies()],
)
async def test_unusable_poll_body_gets_422(
    bot_api: None, api: Api, case: str, kwargs: dict[str, Any]
) -> None:
    """Сценарии «Поле отсутствует», «Неверный формат токена», «Тело — не JSON» и прочие
    несоответствия схеме: стандартная форма ошибок валидации FastAPI."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        response = await client.post(POLL_PATH, **kwargs)

    assert response.status_code == 422, case
    assert isinstance(response.json()["detail"], list)
    assert "www-authenticate" not in response.headers


# --- Лимит тела ---


async def test_body_over_limit_gets_413(bot_api: None, api: Api) -> None:
    """Сценарий «Тело больше лимита»: 64 КиБ + 1 байт с `Content-Length` → 413 с проектным
    телом на обоих маршрутах входа."""

    async def chunks() -> AsyncIterator[bytes]:
        yield b"x" * (MAX_REQUEST_BODY_BYTES + 1)

    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        oversize = b"x" * (MAX_REQUEST_BODY_BYTES + 1)
        responses = [
            await client.post(TELEGRAM_PATH, content=oversize, headers=JSON_HEADERS),
            await client.post(POLL_PATH, content=oversize, headers=JSON_HEADERS),
            # Потоковое тело читает только маршрут с телом: создание его не читает и
            # отвечает как запросу без тела.
            await client.post(TELEGRAM_PATH, content=chunks(), headers=JSON_HEADERS),
            await client.post(POLL_PATH, content=chunks(), headers=JSON_HEADERS),
        ]

    assert [response.status_code for response in responses] == [413, 413, 200, 413]
    for response in (responses[0], responses[1], responses[3]):
        assert response.json() == TOO_LARGE_BODY
    assert set(responses[2].json()) == REQUEST_KEYS


async def test_body_exactly_at_limit_is_not_too_large(bot_api: None, api: Api) -> None:
    """Сценарий «Тело в пределах лимита»: ровно 64 КиБ обрабатывается обычным порядком —
    не 413 (создание игнорирует тело, опрос работает с ним)."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        created = await client.post(
            TELEGRAM_PATH,
            content=padded_body(TELEGRAM_PATH, MAX_REQUEST_BODY_BYTES),
            headers=JSON_HEADERS,
        )
        poll = await client.post(
            POLL_PATH, content=padded_body(POLL_PATH, MAX_REQUEST_BODY_BYTES), headers=JSON_HEADERS
        )

    assert created.status_code == 200
    assert poll.status_code == 410  # токены из заполнителя неизвестны — обычный отказ


# --- Пользователь ---


@pytest.mark.parametrize(
    ("first_name", "last_name", "expected"),
    [
        ("Иван", "Петров", "Иван Петров"),
        ("Иван", None, "Иван"),
        ("Я" * 200, "ю" * 200, ("Я" * 200 + " " + "ю" * 200)[:MAX_NAME_LENGTH]),
    ],
    ids=["first-login", "no-last-name", "long-name"],
)
async def test_first_login_creates_user_with_display_name(
    bot_api: None,
    api: Api,
    first_name: str,
    last_name: str | None,
    expected: str,
) -> None:
    """Сценарии «Первый вход», «Нет фамилии» и «Длинное имя»: пользователь создаётся с именем
    отправителя `/start`; длинное имя усечено до 255 кодовых точек — в ответе и в `/api/me`."""
    async with api(telegram_bot_updates="polling") as (app, client):
        telegram_id = unique_telegram_id()
        response = await log_in(
            app, client, telegram_id=telegram_id, first_name=first_name, last_name=last_name
        )
        assert response.status_code == 200
        body = response.json()
        me = await client.get(ME_PATH, headers=bearer_headers(body["access_token"]))
        users = await count_users(app, telegram_id)

    assert set(body) == TOKEN_KEYS
    assert body["user"]["telegram_id"] == telegram_id
    assert body["user"]["name"] == expected
    uuid.UUID(body["user"]["id"])
    assert me.status_code == 200
    assert me.json()["name"] == expected
    assert users == 1


@pytest.mark.parametrize("telegram_id", [2**32, 2**32 + 12345, 2**52 - 1])
async def test_large_telegram_id_is_kept_exactly(bot_api: None, api: Api, telegram_id: int) -> None:
    """Сценарий «Большой идентификатор»: `telegram_id` больше 2^32 возвращается тем же числом."""
    async with api(telegram_bot_updates="polling") as (app, client):
        response = await log_in(app, client, telegram_id=telegram_id)

    assert response.status_code == 200
    assert response.json()["user"]["telegram_id"] == telegram_id


async def test_repeated_login_updates_name_and_keeps_id(bot_api: None, api: Api) -> None:
    """Сценарий «Имя изменилось в Telegram»: тот же `id`, новое имя, один пользователь."""
    async with api(telegram_bot_updates="polling") as (app, client):
        telegram_id = unique_telegram_id()
        first = await log_in(app, client, telegram_id=telegram_id, last_name="Петров")
        second = await log_in(app, client, telegram_id=telegram_id, last_name="Сидоров")
        users = await count_users(app, telegram_id)

    assert second.json()["user"]["id"] == first.json()["user"]["id"]
    assert second.json()["user"]["name"] == "Иван Сидоров"
    assert users == 1


async def test_parallel_first_logins_create_a_single_user(bot_api: None, api: Api) -> None:
    """Сценарий «Параллельные входы»: двенадцать разных запросов, подтверждённых одним новым
    `telegram_id`, получают токен параллельно — все 200 с одним `user.id`, в базе один
    пользователь."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        telegram_id = unique_telegram_id()
        created = [(await create_login_request(client)).json() for _ in range(12)]
        for request in created:
            await approve_for(app, request["login_token"], telegram_id)
        responses = await asyncio.gather(*(claim(client, request) for request in created))
        users = await count_users(app, telegram_id)

    assert [response.status_code for response in responses] == [200] * 12
    assert len({response.json()["user"]["id"] for response in responses}) == 1
    assert users == 1


# --- Токен доступа ---


async def test_without_jwt_secret_tokens_are_signed_with_development_key(api: Api) -> None:
    """Сценарий «dev без секрета»: без `JWT_SECRET` и без токена бота токены подписываются
    встроенным ключом разработки и принимаются защищённым маршрутом. Выдать такой токен
    может только заглушка входа: вход через Telegram закрыт (503), а с токеном бота сервис
    без секрета не запускается (см. tests/test_config.py)."""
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
        me = await client.get(ME_PATH, headers=bearer_headers(token))

    assert me.status_code == 200


async def test_token_claims_follow_settings(bot_api: None, api: Api) -> None:
    """Сценарии «Утверждения токена» и «Срок действия настраивается»: токен проверяется
    секретом сервиса, `sub` равен `user.id`, `exp − iat` равен `expires_in`."""
    for expires_seconds in (DEFAULT_EXPIRES_SECONDS, 3600):
        async with api(telegram_bot_updates="polling", jwt_expires_seconds=expires_seconds) as (
            app,
            client,
        ):
            body = (await log_in(app, client)).json()
            claims = claims_of(body["access_token"])

            assert jwt.get_unverified_header(body["access_token"])["alg"] == "HS256"
            assert claims["sub"] == body["user"]["id"]
            assert claims["exp"] - claims["iat"] == body["expires_in"] == expires_seconds


# --- Журнал ---


async def test_request_values_never_reach_the_log(
    bot_api: None, api: Api, caplog: pytest.LogCaptureFixture
) -> None:
    """Значения запроса на вход не попадают в журнал маршрутов — ни при создании, ни при
    отказах опроса."""
    async with api(telegram_bot_updates="polling") as (app, client):
        await wait_bot_ready(app)
        with caplog.at_level(logging.DEBUG, logger="app"):
            created = (await create_login_request(client)).json()
            await claim_login(client, created["login_token"], generate_token())
            await claim_login(client, generate_token(), created["secret"])
        log = rendered_log(caplog)

    for value in (created["login_token"], created["secret"]):
        assert value not in log
