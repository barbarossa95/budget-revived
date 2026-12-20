"""Модели счетов: тело создания и переименования, счёт в теле ответа и список счетов.

Отдельный модуль, а не определения рядом с маршрутами: `AccountNameRequest` делят
создание и переименование, `AccountResponse` — список, создание и переименование; здесь же
контракт проверяют тесты. Описания полей попадают в контракт, а из него — в JSDoc
сгенерированного клиента, поэтому правило имени и смысл роли записаны в самих полях.
"""

import unicodedata
from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, RootModel, field_validator

from app.models.account import MAX_ACCOUNT_NAME_LENGTH, AccountRole, role_of


def _is_control(character: str) -> bool:
    """Управляющий символ — категория Unicode `Cc`: U+0000–U+001F и U+007F–U+009F."""
    return unicodedata.category(character) == "Cc"


def _is_visible(character: str) -> bool:
    """Видимый символ: печатный и не пробельный — буква, цифра, знак, эмодзи."""
    return character.isprintable() and not character.isspace()


class AccountNameRequest(BaseModel):
    """Тело создания и переименования счёта: только имя."""

    # Сначала pydantic отбрасывает пробельные символы по краям, затем проверяет длину —
    # по кодовым точкам: `"  " + 100 символов + "  "` проходит, имя из одних пробелов
    # падает на `min_length`. Пробелы внутри имени сохраняются как есть.
    # `extra="ignore"`: неизвестные поля тела отбрасываются — владелец и роль определяет
    # токен, `id` и `created_at` — сервер, подменить их через тело нельзя. Это и умолчание
    # pydantic, но заявлено явно: правило не должно зависеть от настройки по умолчанию.
    model_config = ConfigDict(str_strip_whitespace=True, extra="ignore")

    name: str = Field(
        min_length=1,
        max_length=MAX_ACCOUNT_NAME_LENGTH,
        description=(
            "Имя счёта: 1–100 символов после отбрасывания пробелов по краям, без "
            "управляющих символов и хотя бы с одним видимым символом."
        ),
    )

    @field_validator("name")
    @classmethod
    def _reject_control_characters_and_invisible_names(cls, name: str) -> str:
        """Отвергает имя с управляющим символом и имя без единого видимого символа.

        Управляющие символы (U+0000, табуляция, перевод строки) не видны в интерфейсе, а
        база и журнал обрабатывают их по-разному; имя только из невидимых символов формата
        (U+200B, U+FEFF, U+202E) и пробелов выглядит пустым или обманывает порядок чтения.
        Символы формата внутри видимого имени допустимы: иначе не прошли бы emoji-
        последовательности с U+200D и U+FE0F. Проверка идёт после отбрасывания краевых
        пробелов и длины, поэтому пробельные управляющие символы по краям уже убраны.
        """
        if any(_is_control(character) for character in name):
            raise ValueError("имя содержит управляющий символ")
        if not any(_is_visible(character) for character in name):
            raise ValueError("в имени нет ни одного видимого символа")
        return name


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


def account_response(
    *,
    account_id: UUID,
    name: str,
    owner_id: UUID,
    created_at: datetime,
    user_id: UUID,
) -> AccountResponse:
    """Счёт в теле ответа: роль вычисляется `role_of` относительно пользователя запроса.

    Строится из известных значений — объекту таблицы соответствовать не обязана: ответ
    переименования собирается из `RETURNING` без повторного чтения. Живёт рядом со схемой
    ответа, а не в маршрутах счетов: её собирают маршруты счетов и совместного доступа
    (и следующие вложенные маршруты), а маршрутизаторы друг из друга не импортируются.
    """
    return AccountResponse(
        id=account_id,
        name=name,
        role=role_of(owner_id, user_id),
        created_at=created_at,
    )
