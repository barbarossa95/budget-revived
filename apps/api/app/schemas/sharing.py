"""Модели совместного доступа: тело присоединения к счёту, приглашения (создание и список
активных) и участники счёта.

Отдельный модуль по той же причине, что `app/schemas/accounts.py`: схемы делят маршруты
совместного доступа, и здесь же их проверяет контракт. Описания полей попадают в контракт,
а из него — в JSDoc сгенерированного клиента, поэтому смысл полей записан в самих полях.
"""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, RootModel

from app.models.account import AccountRole

# Предел длины предъявленного токена. Настоящий токен — 43 символа; всё, что длиннее,
# отбрасывается схемой (422), а не найденное среди активных приглашений — 404. Предел
# закрывает и время хеширования произвольно длинной строки.
MAX_INVITE_TOKEN_INPUT_LENGTH = 128


class InviteJoinRequest(BaseModel):
    """Тело присоединения к счёту по приглашению: только токен приглашения."""

    # `extra="ignore"`: неизвестные поля отбрасываются — присоединяется пользователь,
    # которому выдан токен доступа, а счёт определяется приглашением; подменить их через
    # тело нельзя. Это и умолчание pydantic, но заявлено явно — как у `AccountNameRequest`.
    model_config = ConfigDict(extra="ignore")

    token: str = Field(
        min_length=1,
        max_length=MAX_INVITE_TOKEN_INPUT_LENGTH,
        description="Токен приглашения из ссылки; передаётся только в теле запроса.",
    )


class InviteCreatedResponse(BaseModel):
    """Ответ создания приглашения — единственный, где показывается токен."""

    # Все поля обязательные и без значений по умолчанию: ответ строится целиком.
    id: UUID = Field(description="Идентификатор приглашения (UUID).")
    token: str = Field(
        description="Токен приглашения. Возвращается только в этом ответе, повторно недоступен."
    )
    expires_at: datetime = Field(
        description="Момент, после которого приглашение недействительно (ISO 8601, UTC)."
    )
    created_at: datetime = Field(description="Момент создания приглашения (ISO 8601, UTC).")


class InviteResponse(BaseModel):
    """Элемент списка активных приглашений — без токена."""

    id: UUID = Field(description="Идентификатор приглашения (UUID).")
    created_at: datetime = Field(description="Момент создания приглашения (ISO 8601, UTC).")
    expires_at: datetime = Field(
        description="Момент, после которого приглашение недействительно (ISO 8601, UTC)."
    )


class InviteListResponse(RootModel[list[InviteResponse]]):
    """Активные приглашения счёта в порядке создания."""


class MemberResponse(BaseModel):
    """Участник счёта — владелец или пользователь, которому предоставлен доступ."""

    user_id: UUID = Field(description="Идентификатор пользователя (UUID).")
    name: str = Field(description="Текущее имя пользователя.")
    role: AccountRole = Field(
        description="Роль пользователя в счёте: `owner` — владелец, `member` — участник "
        "с совместным доступом."
    )
    joined_at: datetime = Field(
        description="Момент присоединения (ISO 8601, UTC); у владельца — момент создания счёта."
    )


class MemberListResponse(RootModel[list[MemberResponse]]):
    """Владелец и участники счёта: владелец первым, далее по времени присоединения."""
