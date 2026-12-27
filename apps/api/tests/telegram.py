"""Помощники тестов аутентификации: вход через Telegram (запрос, подтверждение, получение
токена), токены доступа и пользователи.

Токены для проверок защищённых маршрутов выпускает (`make_token`) и разбирает (`claims_of`)
сам модуль — напрямую через PyJWT, тоже без кода приложения.

Исключение — `token_for`: он намеренно выпускает токен производственной функцией
(`create_access_token` из `app/core/security.py`), потому что тесты защищённых маршрутов
проверяют не выпуск токена (его проверяет `test_security.py` — независимыми `claims_of` и
`make_token`), а приём токена маршрутом.

Вход через Telegram (`log_in`) повторяет цепочку настоящего входа: браузер создаёт запрос
(`POST /api/auth/telegram`), бот подтверждает его сообщением `/start` — здесь напрямую
функцией модели, той же, что вызывает обработчик, — и браузер получает токен
(`POST /api/auth/telegram/poll`). Приложение при этом должно быть запущено с опросом
сообщений и подменённой сессией Bot API (фикстура `bot_api` и `telegram_bot_updates="polling"`).

Здесь же — то, что нужно каждому защищённому маршруту: пользователь, созданный прямо в базе
(`make_user`), действительный токен для него (`token_for`) и набор запросов, которые обязаны
быть отклонены с 401 (`rejected_requests`, `REJECTED_REQUESTS`).
"""

import secrets
import time
import uuid
from typing import Any

import httpx
import jwt
from fastapi import FastAPI

from app.core.config import DEV_JWT_SECRET
from app.core.security import create_access_token
from app.models.base import utc_now
from app.models.telegram_login_request import ApproveOutcome, approve_login_request
from app.models.user import upsert_user
from tests.bot import wait_bot_ready
from tests.helpers import TEST_JWT_SECRET, app_session

TELEGRAM_PATH = "/api/auth/telegram"
POLL_PATH = "/api/auth/telegram/poll"

# Пользователь из сценариев спецификации.
IVAN_ID = 279_058_397
IVAN_FIRST_NAME = "Иван"
IVAN_LAST_NAME = "Петров"

# Ключ подписи «другого сервиса»: токены, подписанные им, сервис не должен принимать. Не секрет.
ANOTHER_JWT_SECRET = "another-test-secret-9876543210abcdef9876543210abcdef"  # noqa: S105 — фиктивный ключ


async def create_login_request(client: httpx.AsyncClient) -> httpx.Response:
    """`POST /api/auth/telegram` — без тела и без заголовка `Authorization`: ответ создания
    запроса на вход."""
    return await client.post(TELEGRAM_PATH)


async def approve_login(
    app: FastAPI,
    login_token: str,
    *,
    telegram_id: int,
    first_name: str | None = IVAN_FIRST_NAME,
    last_name: str | None = IVAN_LAST_NAME,
) -> ApproveOutcome:
    """Подтверждает запрос аккаунтом — прямо функцией модели, той же, что вызывает
    обработчик бота."""
    name = " ".join(part for part in (first_name, last_name) if part)
    async with app_session(app) as session:
        return await approve_login_request(
            session, token=login_token, telegram_id=telegram_id, name=name, now=utc_now()
        )


async def claim_login(client: httpx.AsyncClient, login_token: str, secret: str) -> httpx.Response:
    """`POST /api/auth/telegram/poll` с токеном и секретом запроса на вход."""
    return await client.post(POLL_PATH, json={"login_token": login_token, "secret": secret})


async def log_in(
    app: FastAPI,
    client: httpx.AsyncClient,
    *,
    telegram_id: int | None = None,
    first_name: str | None = IVAN_FIRST_NAME,
    last_name: str | None = IVAN_LAST_NAME,
) -> httpx.Response:
    """Вход целиком: создание запроса, подтверждение аккаунтом, получение токена — возвращает
    ответ `POST /api/auth/telegram/poll` (200 с токеном доступа)."""
    await wait_bot_ready(app)
    created = await create_login_request(client)
    assert created.status_code == 200, created.text
    request = created.json()
    approved = await approve_login(
        app,
        request["login_token"],
        telegram_id=telegram_id if telegram_id is not None else unique_telegram_id(),
        first_name=first_name,
        last_name=last_name,
    )
    assert approved is ApproveOutcome.APPROVED
    return await claim_login(client, request["login_token"], request["secret"])


def tamper_signature(token: str) -> str:
    """Заменяет три последних символа подписи JWT, не переподписывая его.

    Одного последнего символа мало: он кодирует лишь часть последнего байта, и другое
    его значение может раскодироваться в те же байты подписи.
    """
    header_and_payload, signature = token.rsplit(".", 1)
    replacement = "AAA" if not signature.endswith("AAA") else "BBB"
    return f"{header_and_payload}.{signature[:-3]}{replacement}"


def make_token(sub: str, *, secret: str = TEST_JWT_SECRET, issued_at: int, lifetime: int) -> str:
    """Токен доступа (HS256) напрямую через PyJWT: `sub`, `iat`, `exp = iat + lifetime`."""
    return jwt.encode(
        {"sub": sub, "iat": issued_at, "exp": issued_at + lifetime}, secret, algorithm="HS256"
    )


def claims_of(token: str, secret: str = TEST_JWT_SECRET) -> dict[str, Any]:
    """Утверждения токена — напрямую через PyJWT (с проверкой подписи), без кода приложения."""
    return dict(jwt.decode(token, secret, algorithms=["HS256"]))


def unique_telegram_id() -> int:
    """Случайный идентификатор пользователя Telegram (до 52 значащих бит) — свой у каждого теста:
    база у тестов общая, поэтому счёт строк всегда идёт по своему идентификатору."""
    return secrets.randbelow(2**52 - 1) + 1


def now() -> int:
    """Текущее Unix-время — для времени выдачи токенов."""
    return int(time.time())


def bearer_headers(token: str) -> dict[str, str]:
    """Заголовок защищённого запроса: `Authorization: Bearer <токен>`."""
    return {"Authorization": f"Bearer {token}"}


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


# Имена случаев, в которых защищённый маршрут обязан ответить 401 (см. `rejected_requests`).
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


def rejected_requests(valid: str, user_id: uuid.UUID) -> dict[str, dict[str, str] | None]:
    """Запросы к защищённому маршруту, которые обязаны получить 401: имя случая → заголовки."""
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
