"""Помощники тестов аутентификации: подписанные данные Telegram и токены доступа.

Подпись и кодирование выполняются здесь независимо от `app/core/security.py` — по алгоритму
из документации Telegram (core.telegram.org/bots/webapps, «Validating data received via the
Mini App»): тесты сверяют производственный код с независимой реализацией.
"""

import hashlib
import hmac
import json
import secrets
import time
from collections.abc import Mapping, Sequence
from random import SystemRandom
from typing import Any
from urllib.parse import parse_qsl, urlencode

import jwt

from tests.helpers import TEST_BOT_TOKEN, TEST_JWT_SECRET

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
