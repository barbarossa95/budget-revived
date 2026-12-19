"""Модели аутентификации: ответ с токеном, пользователь и тело ошибки.

Отдельный модуль, а не определения рядом с маршрутами: `TokenResponse` делят два
маршрута входа, `UserResponse` — вход и `GET /api/me`; здесь же контракт проверяют тесты.
"""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.core.security import MAX_TELEGRAM_ID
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


# Предел `init_data`: документация Telegram не задаёт максимума, а percent-кодированная
# кириллица с полями `chat`, `start_param` и `signature` может подойти к 4096 символам —
# меньший предел означал бы постоянный отказ реальному пользователю. С запасом на
# JSON-экранирование значение не достигает лимита тела запроса (64 КиБ), поэтому это
# граница контракта для клиента, а не дубль лимита тела.
INIT_DATA_MAX_LENGTH = 8192


class TelegramLoginRequest(BaseModel):
    """Тело входа: данные `initData` Mini App в том виде, в каком их прислал Telegram."""

    init_data: str = Field(min_length=1, max_length=INIT_DATA_MAX_LENGTH)


class DevLoginRequest(BaseModel):
    """Тело заглушки входа для разработки: пользователь задаётся идентификатором Telegram."""

    # Строго целое число (не логическое значение, не дробное, не строка) в диапазоне
    # колонки базы: значения вне его переполняли бы 64-битное целое SQLite — 500 вместо 422.
    telegram_id: int = Field(gt=0, le=MAX_TELEGRAM_ID, strict=True)
    # Предел — ширина колонки `users.name`. Строку с одиноким суррогатом (`"\ud800"` в JSON)
    # отбрасывает сам pydantic: её невозможно закодировать в UTF-8, то есть сохранить.
    name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME_LENGTH)
