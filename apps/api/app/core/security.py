"""Токены доступа: выпуск и проверка (HS256, PyJWT).

Чистая криптография без FastAPI и базы данных: функции принимают секреты и время
параметрами и вызываются напрямую из тестов (с управляемым временем). Исключения несут
только код причины — никогда сами токены или секреты.
"""

import time
from uuid import UUID

import jwt

# Telegram передаёт `id` пользователя целым, которое может превышать 32 бита (до 52
# значащих бит). Колонка базы — 64-битовое целое, поэтому большее число сохранить нельзя,
# и такой идентификатор считается непригодным.
MAX_TELEGRAM_ID = 2**63 - 1
# Имя пользователя без имени и фамилии — и то же для заглушки входа.
FALLBACK_NAME = "Пользователь"


# --- Токены доступа ---

JWT_ALGORITHM = "HS256"


class InvalidTokenError(Exception):
    """Токен доступа не прошёл проверку.

    `reason` — класс ошибки проверки или `invalid_subject`: попадает в журнал для
    диагностики. Текст исходной ошибки не переносится — в нём может оказаться фрагмент
    токена.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def create_access_token(
    user_id: UUID, *, secret: str, expires_seconds: int, now: int | None = None
) -> str:
    """Подписывает токен доступа (HS256): `sub` — идентификатор пользователя, `iat` — время
    выдачи, `exp` — `iat` плюс срок действия."""
    issued_at = int(time.time()) if now is None else now
    return jwt.encode(
        {"sub": str(user_id), "iat": issued_at, "exp": issued_at + expires_seconds},
        secret,
        algorithm=JWT_ALGORITHM,
    )


def decode_access_token(token: str, *, secret: str) -> UUID:
    """Проверяет подпись, срок и обязательные утверждения токена; возвращает `sub`.

    Явный список алгоритмов закрывает подмену `alg` (в том числе `none`). Любой отказ —
    `InvalidTokenError` без текста исходной ошибки. `InvalidKeyError` (пустой ключ) не
    перехватывается: это ошибка конфигурации, невозможная после `validate_for_startup()`;
    она остаётся 500, а не маскируется под 401.
    """
    try:
        claims = jwt.decode(
            token, secret, algorithms=[JWT_ALGORITHM], options={"require": ["exp", "iat", "sub"]}
        )
    except jwt.InvalidTokenError as error:
        raise InvalidTokenError(type(error).__name__) from None
    subject = claims.get("sub")
    if not isinstance(subject, str):
        raise InvalidTokenError("invalid_subject")
    try:
        return UUID(subject)
    except ValueError:
        raise InvalidTokenError("invalid_subject") from None
