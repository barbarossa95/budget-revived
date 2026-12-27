"""Модели аутентификации: запрос на вход и его получение, ответ с токеном, пользователь
и тело ошибки.

Отдельный модуль, а не определения рядом с маршрутами: `TokenResponse` делят получение
токена и заглушка входа, `UserResponse` — вход и `GET /api/me`; здесь же контракт проверяют
тесты. Описания полей попадают в контракт, а из него — в JSDoc сгенерированного клиента.
"""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.core.security import MAX_TELEGRAM_ID
from app.core.tokens import TOKEN_PATTERN
from app.models.user import MAX_NAME_LENGTH

# Имя схемы авторизации по RFC 6750 — не секрет, поэтому вынесено в константу с типом.
BEARER: Literal["Bearer"] = "Bearer"


class UserResponse(BaseModel):
    """Пользователь, которому выдан токен."""

    id: UUID
    name: str
    telegram_id: int


class TokenResponse(BaseModel):
    """Токен доступа и пользователь, которому он выдан."""

    access_token: str
    # Без значения по умолчанию: поле обязательно и в теле ответа, и в контракте.
    token_type: Literal["Bearer"]
    expires_in: int
    user: UserResponse


class ErrorResponse(BaseModel):
    """Тело ошибки в проектной форме: `{"detail": "<сообщение>"}`."""

    detail: str


class LoginRequestResponse(BaseModel):
    """Запрос на вход создан: токен, секрет и ссылка для Telegram.

    Открытые значения показываются только в этом ответе — в базе хранятся их дайджесты.
    Все поля обязательные и без значений по умолчанию: ответ строится целиком.
    """

    login_token: str = Field(
        description="Токен запроса на вход: входит в ссылку и передаётся боту сообщением "
        "`/start <login_token>`."
    )
    secret: str = Field(
        description="Секрет запроса на вход: передаётся только в теле "
        "`POST /api/auth/telegram/poll`."
    )
    deep_link: str = Field(
        description="Глубокая ссылка бота `https://t.me/<имя бота>?start=<login_token>`: "
        "её открывают в Telegram и нажимают «Начать»."
    )
    expires_in: int = Field(description="Срок действия запроса в секундах с момента создания.")


class LoginPendingResponse(BaseModel):
    """Запрос на вход ещё ожидает подтверждения в Telegram."""

    status: Literal["pending"] = "pending"


class LoginPollRequest(BaseModel):
    """Тело получения токена доступа: токен и секрет из ответа создания запроса на вход."""

    # Строго 43 символа алфавита base64url: хеши вычисляются только из прошедших шаблон
    # значений, поэтому в базу не попадает ничего произвольного.
    login_token: str = Field(
        pattern=TOKEN_PATTERN, description="Токен запроса на вход (`login_token` ответа создания)."
    )
    secret: str = Field(
        pattern=TOKEN_PATTERN, description="Секрет запроса на вход (`secret` ответа создания)."
    )


class DevLoginRequest(BaseModel):
    """Тело заглушки входа для разработки: пользователь задаётся идентификатором Telegram."""

    # Строго целое число (не логическое значение, не дробное, не строка) в диапазоне
    # колонки базы: значения вне его переполняли бы 64-битное целое SQLite — 500 вместо 422.
    telegram_id: int = Field(gt=0, le=MAX_TELEGRAM_ID, strict=True)
    # Предел — ширина колонки `users.name`. Строку с одиноким суррогатом (`"\ud800"` в JSON)
    # отбрасывает сам pydantic: её невозможно закодировать в UTF-8, то есть сохранить.
    name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME_LENGTH)
