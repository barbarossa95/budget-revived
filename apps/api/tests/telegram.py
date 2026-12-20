"""Помощники тестов аутентификации: подписанные данные Telegram и токены доступа.

Подпись и кодирование `initData` выполняются здесь независимо от `app/core/security.py` — по
алгоритму из документации Telegram (core.telegram.org/bots/webapps, «Validating data received
via the Mini App»): тесты сверяют производственный код с независимой реализацией. Токены
для этого выпускает (`make_token`) и разбирает (`claims_of`) сам модуль — напрямую через
PyJWT, тоже без кода приложения.

Исключение — `token_for`: он намеренно выпускает токен производственной функцией
(`create_access_token` из `app/core/security.py`), потому что тесты защищённых маршрутов
проверяют не выпуск токена (его проверяет `test_security.py` — независимыми `claims_of` и
`make_token`), а приём токена маршрутом.

Здесь же — то, что нужно каждому защищённому маршруту: пользователь, созданный прямо в базе
(`make_user`), действительный токен для него (`token_for`) и набор запросов, которые обязаны
быть отклонены с 401 (`rejected_requests`, `REJECTED_REQUESTS`).
"""

import hashlib
import hmac
import json
import secrets
import time
import uuid
from collections.abc import Mapping, Sequence
from random import SystemRandom
from typing import Any
from urllib.parse import parse_qsl, urlencode

import jwt
from fastapi import FastAPI

from app.core.config import DEV_JWT_SECRET
from app.core.security import create_access_token
from app.models.user import upsert_user
from tests.helpers import TEST_BOT_TOKEN, TEST_JWT_SECRET, app_session

RANDOM = SystemRandom()

# Фиксированный вектор из design.md (решение 3), подписан токеном `TEST_BOT_TOKEN`.
FIXED_VECTOR_BOT_TOKEN = TEST_BOT_TOKEN
FIXED_VECTOR_FIELDS = {
    "auth_date": "1700000000",
    "query_id": "AAHdHcLAAAAADcjGZgWW9xT8",
    "user": '{"id":279058397,"first_name":"Vladislav"}',
}
FIXED_VECTOR_AUTH_DATE = 1_700_000_000
FIXED_VECTOR_TELEGRAM_ID = 279_058_397
FIXED_VECTOR_HASH = "397b16411b735f4d4952c8378b38582983b76c5691e8e9c339bb9c6a89627f48"

# Токен «другого бота»: данными, подписанными им, сервис не должен доверять. Не секрет.
OTHER_BOT_TOKEN = "9876543210:AAEx1234567890abcdefghijklmnopqrstuvwxyz123"  # noqa: S105 — фиктивный токен
# Ключ подписи «другого сервиса»: токены, подписанные им, сервис не должен принимать. Не секрет.
ANOTHER_JWT_SECRET = "another-test-secret-9876543210abcdef9876543210abcdef"  # noqa: S105 — фиктивный ключ


def init_data_secret(bot_token: str) -> bytes:
    """Ключ проверки подписи: HMAC-SHA-256 от токена бота с ключом `WebAppData`.

    В документации Telegram вызов записан как `HMAC_SHA256(<bot_token>, "WebAppData")`;
    сообщение здесь — токен бота, ключ — константа.
    """
    return hmac.new(b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256).digest()


def data_check_string(pairs: Sequence[tuple[str, str]]) -> str:
    """Строка проверки: все полученные поля, кроме `hash`, отсортированы и соединены `\\n`."""
    return "\n".join(f"{key}={value}" for key, value in sorted(pairs) if key != "hash")


def encode_init_data(pairs: Sequence[tuple[str, str]]) -> str:
    """Кодирует пары «поле-значение» как строку запроса — так же, как `URLSearchParams`."""
    return urlencode(pairs)


def sign_pairs(pairs: Sequence[tuple[str, str]], bot_token: str = TEST_BOT_TOKEN) -> str:
    """`initData` из пар «поле-значение» в заданном составе, с дубликатами в том числе:
    `hash` — hex(HMAC-SHA-256 от строки проверки); поля в перемешанном порядке."""
    signature = hmac.new(
        init_data_secret(bot_token),
        data_check_string(pairs).encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    signed = [*pairs, ("hash", signature)]
    RANDOM.shuffle(signed)
    return encode_init_data(signed)


def sign_init_data(fields: Mapping[str, str], bot_token: str = TEST_BOT_TOKEN) -> str:
    """`initData` из полей без повторений — подписанные данные, как их прислал бы Telegram."""
    return sign_pairs(list(fields.items()), bot_token)


def make_init_data(
    *,
    telegram_id: int,
    first_name: str = "Иван",
    last_name: str | None = None,
    auth_date: int,
    user: str | None = None,
    extra_fields: Mapping[str, str] | None = None,
    bot_token: str = TEST_BOT_TOKEN,
) -> str:
    """Подписанные данные, как их прислал бы Telegram для пользователя.

    `user` задаёт значение поля `user` целиком (для непригодных значений), `extra_fields`
    добавляет прочие поля initData (`signature`, `chat_instance`, …).
    """
    if user is None:
        user_object: dict[str, object] = {"id": telegram_id, "first_name": first_name}
        if last_name is not None:
            user_object["last_name"] = last_name
        user = json.dumps(user_object, ensure_ascii=False, separators=(",", ":"))
    fields = {
        "auth_date": str(auth_date),
        "query_id": "AAHdHcLAAAAADcjGZgWW9xT8",
        "user": user,
        **(extra_fields or {}),
    }
    return sign_init_data(fields, bot_token)


def parse_init_data(init_data: str) -> list[tuple[str, str]]:
    """Пары «поле-значение» в том порядке, в каком они закодированы в строке."""
    return parse_qsl(init_data, keep_blank_values=True)


def field_values(init_data: str, name: str) -> list[str]:
    """Все значения поля (обычно одно; два — если поле продублировано)."""
    return [value for key, value in parse_init_data(init_data) if key == name]


def replace_field(init_data: str, name: str, value: str) -> str:
    """Подменяет значение поля, не переподписывая данные: `hash` остаётся прежним, поэтому
    подпись больше не соответствует данным."""
    return encode_init_data(
        [
            (key, value if key == name else old_value)
            for key, old_value in parse_init_data(init_data)
        ]
    )


def remove_fields(init_data: str, *names: str) -> str:
    """Убирает поля (`hash`, `auth_date`, `user`), ничего больше не меняя."""
    return encode_init_data(
        [(key, value) for key, value in parse_init_data(init_data) if key not in names]
    )


def add_fields(init_data: str, *pairs: tuple[str, str]) -> str:
    """Дописывает пары «поле-значение» (дубликат поля), не переподписывая данные."""
    return encode_init_data([*parse_init_data(init_data), *pairs])


def tamper_hash(init_data: str) -> str:
    """Меняет первый символ `hash` на другой шестнадцатеричный — подпись больше не совпадает."""
    (signature,) = field_values(init_data, "hash")
    another_digit = "0" if signature[0] != "0" else "1"
    return replace_field(init_data, "hash", another_digit + signature[1:])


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
    """Текущее Unix-время — для `auth_date` свежих данных и времени выдачи токенов."""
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
