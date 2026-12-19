"""Тесты `GET /api/me` — сценарии требований о токене доступа и текущем пользователе."""

import json

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import delete

from app.models.user import User
from tests.helpers import app_session
from tests.telegram import (
    REJECTED_REQUESTS,
    bearer_headers,
    make_user,
    rejected_requests,
    token_for,
    unique_telegram_id,
)

ME_PATH = "/api/me"
UNAUTHORIZED_BODY = {"detail": "Недействительный или просроченный токен"}
# Тело 401 в том виде, в каком его сериализует приложение (без пробелов, UTF-8).
UNAUTHORIZED_CONTENT = json.dumps(
    UNAUTHORIZED_BODY, ensure_ascii=False, separators=(",", ":")
).encode()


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
