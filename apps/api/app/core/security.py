"""Проверка данных входа Telegram и токены доступа.

Чистая криптография без FastAPI и базы данных: функции принимают секреты и время
параметрами и вызываются напрямую из тестов (с фиксированным вектором и управляемым
временем). Исключения несут только код причины — никогда сами данные или секреты.
"""

import hashlib
import hmac
import json
import re
import time
from dataclasses import dataclass
from enum import StrEnum
from urllib.parse import parse_qsl
from uuid import UUID

import jwt

# Telegram передаёт `id` пользователя в поле со свободной схемой JSON: число может
# превышать 32 бита (до 52 значащих бит). Колонка базы — 64-битовое целое, поэтому
# большее число сохранить нельзя, и такие данные считаются непригодными.
MAX_TELEGRAM_ID = 2**63 - 1
# `auth_date` — Unix-время: только ASCII-цифры (без знака, пробелов и `_`), не длиннее
# 13 (10^13 секунд — XXIII век). Верхняя граница длины обязательна: преобразование
# целого из строки в Python ограничено 4300 цифрами, и более длинная цепочка цифр
# давала бы не отказ, а внутреннюю ошибку.
AUTH_DATE_MAX_DIGITS = 13
AUTH_DATE_PATTERN = re.compile(rf"[0-9]{{1,{AUTH_DATE_MAX_DIGITS}}}")
# Имя пользователя без имени и фамилии в данных Telegram — и то же для заглушки входа.
FALLBACK_NAME = "Пользователь"


class RejectionReason(StrEnum):
    """Код причины отклонения данных Telegram — попадает в журнал вместо самих данных."""

    NOT_CONFIGURED = "not_configured"
    MALFORMED = "malformed"
    MISSING_HASH = "missing_hash"
    INVALID_SIGNATURE = "invalid_signature"
    MISSING_AUTH_DATE = "missing_auth_date"
    INVALID_AUTH_DATE = "invalid_auth_date"
    EXPIRED = "expired"
    MISSING_USER = "missing_user"
    INVALID_USER = "invalid_user"


class InvalidInitDataError(Exception):
    """Данные входа Telegram отклонены; `code` — причина, без фрагментов самих данных."""

    def __init__(self, code: RejectionReason) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class TelegramUser:
    """Пользователь из проверенных данных Telegram."""

    id: int
    first_name: str | None
    last_name: str | None

    @property
    def display_name(self) -> str:
        """Имя и фамилия без краевых пробелов через пробел; пустые части отбрасываются.

        Если обе части пусты или отсутствуют — «Пользователь <id>». До ширины колонки
        имя усекает `fit_name` при записи (`app/models/user.py`).
        """
        parts = [part.strip() for part in (self.first_name, self.last_name) if part is not None]
        return " ".join(part for part in parts if part) or f"{FALLBACK_NAME} {self.id}"


def _name_part(value: object) -> str | None:
    """`first_name` или `last_name`, если это строка, которую можно записать в базу.

    Всё остальное (число, объект, `null`, одиночный суррогат, который не кодируется
    в UTF-8) считается отсутствующим: некорректные поля не должны давать 500.
    """
    if not isinstance(value, str):
        return None
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return None
    return value


def _telegram_user(value: str) -> TelegramUser | None:
    """Разбирает поле `user`: JSON-объект с положительным целым `id`.

    Непригодное значение целиком — причина отказа.
    """
    try:
        user = json.loads(value)
    except (ValueError, RecursionError):
        return None
    if not isinstance(user, dict):
        return None
    identifier = user.get("id")
    if (
        isinstance(identifier, bool)
        or not isinstance(identifier, int)
        or not 0 < identifier <= MAX_TELEGRAM_ID
    ):
        return None
    return TelegramUser(
        id=identifier,
        first_name=_name_part(user.get("first_name")),
        last_name=_name_part(user.get("last_name")),
    )


def _values(pairs: list[tuple[str, str]], field: str) -> list[str]:
    """Все значения поля в порядке получения (обычно одно; два — если поле продублировано)."""
    return [value for key, value in pairs if key == field]


def verify_init_data(
    init_data: str,
    *,
    bot_token: str | None,
    max_age_seconds: int,
    now: float | None = None,
) -> TelegramUser:
    """Проверяет подпись и свежесть данных Mini App, затем разбирает пользователя.

    Шаги строго по порядку — данные используются только после проверки подписи
    (core.telegram.org/bots/webapps, «Validating data received via the Mini App»):

    1. Токен бота не задан — `not_configured` (fail closed: без секрета подпись
       проверить нельзя).
    2. Строка разбирается как query string; пара без `=` — `malformed`.
    3. Поле `hash` встречается ровно один раз, иначе `missing_hash` или `invalid_signature`.
    4. Строка проверки — все полученные поля, кроме `hash`, отсортированные, `key=value`
       через `\\n` (с декодированными значениями).
    5. Ключ — HMAC-SHA-256 от токена бота с ключом `WebAppData`.
    6. Ожидаемый `hash` — hex(HMAC-SHA-256 от строки проверки с этим ключом).
    7. Сравнение постоянного времени; несовпадение — `invalid_signature`.
    8. `auth_date` встречается ровно один раз и является положительным целым числом
        не длиннее 13 цифр, иначе `missing_auth_date` или `invalid_auth_date`; старше
        `max_age_seconds` — `expired`.
        Дата в будущем принимается: её подписал Telegram, значит это расхождение часов.
    9. Поле `user` встречается ровно один раз и содержит пригодный объект (целый `id`
        от 1 до `MAX_TELEGRAM_ID`), иначе `missing_user` или `invalid_user`.

    `now` передаётся параметром, чтобы проверять границу свежести, не меняя время.
    Любой отказ — `InvalidInitDataError`, поднятый `from None`: связанная ошибка
    (например, ошибка разбора с фрагментом `init_data`) не должна попасть в трейсбек.
    """
    if bot_token is None:
        raise InvalidInitDataError(RejectionReason.NOT_CONFIGURED) from None
    try:
        pairs = parse_qsl(init_data, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        raise InvalidInitDataError(RejectionReason.MALFORMED) from None

    hashes = _values(pairs, "hash")
    if not hashes:
        raise InvalidInitDataError(RejectionReason.MISSING_HASH) from None
    if len(hashes) != 1:
        raise InvalidInitDataError(RejectionReason.INVALID_SIGNATURE) from None

    try:
        data_check_string = "\n".join(
            f"{key}={value}" for key, value in sorted(pairs) if key != "hash"
        )
        secret = hmac.new(b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256).digest()
        expected = hmac.new(secret, data_check_string.encode("utf-8"), hashlib.sha256).hexdigest()
        given = hashes[0].strip().lower().encode("utf-8")
    except UnicodeEncodeError:
        # Суррогаты, которые невозможно закодировать в UTF-8, — не данные Telegram.
        raise InvalidInitDataError(RejectionReason.MALFORMED) from None
    if not hmac.compare_digest(expected.encode("ascii"), given):
        raise InvalidInitDataError(RejectionReason.INVALID_SIGNATURE) from None

    auth_dates = _values(pairs, "auth_date")
    if not auth_dates:
        raise InvalidInitDataError(RejectionReason.MISSING_AUTH_DATE) from None
    if len(auth_dates) != 1 or not AUTH_DATE_PATTERN.fullmatch(auth_dates[0]):
        raise InvalidInitDataError(RejectionReason.INVALID_AUTH_DATE) from None
    auth_date = int(auth_dates[0])
    if auth_date < 1:
        raise InvalidInitDataError(RejectionReason.INVALID_AUTH_DATE) from None
    moment = time.time() if now is None else now
    if moment - auth_date > max_age_seconds:
        raise InvalidInitDataError(RejectionReason.EXPIRED) from None

    users = _values(pairs, "user")
    if not users:
        raise InvalidInitDataError(RejectionReason.MISSING_USER) from None
    telegram_user = _telegram_user(users[0]) if len(users) == 1 else None
    if telegram_user is None:
        raise InvalidInitDataError(RejectionReason.INVALID_USER) from None
    return telegram_user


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
