"""Тесты `GET /api/me` — сценарии требований о токене доступа и текущем пользователе."""

import json
import time
import uuid
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import delete

from app.core.config import DEV_JWT_SECRET
from app.core.security import create_access_token
from app.models.user import User, upsert_user
from tests.helpers import TEST_JWT_SECRET, app_session
from tests.telegram import (
    ANOTHER_JWT_SECRET,
    bearer_headers,
    tamper_signature,
    unique_telegram_id,
)

ME_PATH = "/api/me"
UNAUTHORIZED_BODY = {"detail": "Недействительный или просроченный токен"}
# Тело 401 в том виде, в каком его сериализует приложение (без пробелов, UTF-8).
UNAUTHORIZED_CONTENT = json.dumps(
    UNAUTHORIZED_BODY, ensure_ascii=False, separators=(",", ":")
).encode()
REJECTED_REQUESTS = [
    "no-header",
    "bearer-without-value",
    "basic-scheme",
    "garbage",
    "altered-signature",
    "another-key",
    "development-key",
    "expired",
    "unknown-user",
]


async def make_user(app: FastAPI, telegram_id: int | None = None) -> uuid.UUID:
    """Создаёт пользователя прямо в базе и возвращает его `id`."""
    async with app_session(app) as session:
        user_id = await upsert_user(
            session,
            telegram_id=telegram_id if telegram_id is not None else unique_telegram_id(),
            name="Иван Петров",
        )
        await session.commit()
    return user_id


def token_for(user_id: uuid.UUID, **overrides: Any) -> str:
    """Действительный на момент вызова токен для пользователя (срок 3600 секунд)."""
    arguments: dict[str, Any] = {
        "secret": TEST_JWT_SECRET,
        "expires_seconds": 3600,
        "now": int(time.time()),
    }
    arguments.update(overrides)
    return create_access_token(user_id, **arguments)


def rejected_requests(valid: str, user_id: uuid.UUID) -> dict[str, dict[str, str] | None]:
    """Запросы к `/api/me`, которые обязаны получить 401: имя случая → заголовки."""
    now = int(time.time())
    return {
        "no-header": None,
        "bearer-without-value": {"Authorization": "Bearer"},
        "basic-scheme": {"Authorization": "Basic aXY6MTIzNDU2"},
        "garbage": {"Authorization": "Bearer not-a-token"},
        "altered-signature": bearer_headers(tamper_signature(valid)),
        "another-key": bearer_headers(token_for(user_id, secret=ANOTHER_JWT_SECRET)),
        "development-key": bearer_headers(token_for(user_id, secret=DEV_JWT_SECRET)),
        "expired": bearer_headers(token_for(user_id, now=now - 7200, expires_seconds=3600)),
        "unknown-user": bearer_headers(token_for(uuid.uuid4())),
    }


async def test_valid_token_returns_the_user(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Сценарий «Действительный токен»: тело — пользователь, которому выдан токен."""
    telegram_id = unique_telegram_id()
    user_id = await make_user(app, telegram_id)

    response = await client.get(ME_PATH, headers=bearer_headers(token_for(user_id)))

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json() == {
        "id": str(user_id),
        "name": "Иван Петров",
        "telegram_id": telegram_id,
    }
    assert "www-authenticate" not in response.headers


async def test_large_telegram_id_is_returned_exactly(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Большой идентификатор»: `telegram_id` больше 2^32 возвращается тем же числом."""
    telegram_id = 2**52 - 1
    user_id = await make_user(app, telegram_id)

    response = await client.get(ME_PATH, headers=bearer_headers(token_for(user_id)))

    assert response.status_code == 200
    assert response.json()["telegram_id"] == telegram_id


async def test_token_stops_working_once_the_user_is_gone(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Пользователь читается из базы при каждом запросе: токен удалённого пользователя
    перестаёт работать сразу, а не до истечения срока."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    assert (await client.get(ME_PATH, headers=headers)).status_code == 200

    async with app_session(app) as session:
        await session.execute(delete(User).where(User.id == user_id))
        await session.commit()

    response = await client.get(ME_PATH, headers=headers)

    assert response.status_code == 401
    assert response.json() == UNAUTHORIZED_BODY


@pytest.mark.parametrize("case", REJECTED_REQUESTS)
async def test_request_without_valid_token_gets_unauthorized(
    app: FastAPI, client: httpx.AsyncClient, case: str
) -> None:
    """Сценарии «Заголовок отсутствует», «Другая схема авторизации», «Изменённый токен»,
    «Чужой ключ», «Просроченный токен», «Пользователь не существует»: 401 с единым телом
    и заголовком `WWW-Authenticate: Bearer`."""
    user_id = await make_user(app)
    headers = rejected_requests(token_for(user_id), user_id)[case]

    response = await client.get(ME_PATH, headers=headers)

    assert response.status_code == 401, case
    assert response.headers["www-authenticate"] == "Bearer", case
    assert response.json() == UNAUTHORIZED_BODY, case


async def test_all_refusals_have_byte_identical_bodies(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Ответ на любой отказ одинаков: по нему нельзя узнать, на каком шаге токен отвергнут."""
    user_id = await make_user(app)
    requests = rejected_requests(token_for(user_id), user_id)

    responses = [await client.get(ME_PATH, headers=headers) for headers in requests.values()]

    assert [response.status_code for response in responses] == [401] * len(requests)
    assert {response.content for response in responses} == {UNAUTHORIZED_CONTENT}
