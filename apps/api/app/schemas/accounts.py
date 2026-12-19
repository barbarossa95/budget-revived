"""Модели счетов: тело создания и переименования, счёт в теле ответа и список счетов.

Отдельный модуль, а не определения рядом с маршрутами: `AccountNameRequest` делят
создание и переименование, `AccountResponse` — список, создание и переименование; здесь же
контракт проверяют тесты. Описания полей попадают в контракт, а из него — в JSDoc
сгенерированного клиента, поэтому правило имени и смысл роли записаны в самих полях.
"""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, RootModel

from app.models.account import MAX_ACCOUNT_NAME_LENGTH, AccountRole


class AccountNameRequest(BaseModel):
    """Тело создания и переименования счёта: только имя."""

    # Сначала pydantic отбрасывает пробельные символы по краям, затем проверяет длину —
    # по кодовым точкам: `"  " + 100 символов + "  "` проходит, имя из одних пробелов
    # падает на `min_length`. Пробелы внутри имени сохраняются как есть.
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(
        min_length=1,
        max_length=MAX_ACCOUNT_NAME_LENGTH,
        description="Имя счёта: 1–100 символов после отбрасывания пробелов по краям.",
    )


class AccountResponse(BaseModel):
    """Счёт в теле ответа; `role` — роль пользователя, которому выдан токен, в этом счёте."""

    # Все поля обязательные и без значений по умолчанию: ответ строится целиком.
    id: UUID = Field(description="Идентификатор счёта (UUID).")
    name: str = Field(description="Имя счёта.")
    role: AccountRole = Field(
        description="Роль пользователя в счёте: `owner` — владелец, `member` — участник "
        "с совместным доступом."
    )
    created_at: datetime = Field(description="Момент создания счёта (ISO 8601, UTC).")


class AccountListResponse(RootModel[list[AccountResponse]]):
    """Счета, доступные пользователю, в порядке создания."""
