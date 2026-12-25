"""Модели операций: тело создания, изменения и перехода между группами, операция в теле
ответа, список операций и балансы счёта.

Отдельный модуль по той же причине, что `app/schemas/accounts.py`: схемы делят маршруты
операций, и здесь же их проверяет контракт. Описания полей попадают в контракт, а из него —
в JSDoc сгенерированного клиента, поэтому правила суммы, даты и группы записаны в самих
полях.
"""

import datetime
import re
from typing import Annotated, Any, Literal, cast
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from app.models.operation import (
    DATED_GROUPS,
    MAX_DESCRIPTION_LENGTH,
    OperationGroup,
    OperationType,
    amount_minor,
)
from app.schemas.text import has_control_character, has_visible_character

# Сумма — строка: от 1 до 8 цифр, точка и ровно 2 цифры (`"1234.56"`). Якоря строгие:
# пробелы и перевод строки по краям не проходят. Ведущие нули допускаются (`"01.00"`).
AMOUNT_PATTERN = r"^[0-9]{1,8}\.[0-9]{2}$"
# Баланс — та же запись со знаком: отрицательный начинается с `-`.
BALANCE_PATTERN = r"^-?[0-9]+\.[0-9]{2}$"
# Дата — только календарная дата `ГГГГ-ММ-ДД` из ASCII-цифр: без времени и иных форматов.
DATE_TEXT_PATTERN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def amount_is_positive(value: str | None) -> str | None:
    """Сумма строго больше нуля: `"0.00"` проходит шаблон, но операцией не становится.

    `None` возвращается без изменений: валидатор необязательного поля вызывается и с
    `None`, а без этой проверки тело изменения с `null` даёт 500 вместо 422.
    """
    if value is None:
        return value
    if amount_minor(value) <= 0:
        raise ValueError("сумма должна быть больше нуля")
    return value


def date_is_calendar_date_text(value: object) -> object:
    """Дата — только строка `ГГГГ-ММ-ДД` (или `None`).

    Без этой проверки средство валидации принимает дату со временем (`"2026-12-20T00:00:00"`)
    и часть чисел, а строгий режим (`strict=True`) в теле FastAPI непригоден — отвергает и
    корректную строку. Существование даты (`"2026-02-30"`) проверяет штатный разбор.
    """
    if value is None:
        return value
    if not isinstance(value, str) or DATE_TEXT_PATTERN.fullmatch(value) is None:
        raise ValueError("дата должна быть календарной датой в формате ГГГГ-ММ-ДД")
    return value


def description_is_single_line(value: object) -> object:
    """Описание — однострочный текст: пробелы по краям отбрасываются, пустая строка — это
    «без описания» (`None`), управляющий символ и текст без единого видимого символа
    отвергаются. То же правило, что у имени счёта, но пустое описание — не ошибка."""
    if value is None or not isinstance(value, str):
        return value
    text = value.strip()
    if not text:
        return None
    if has_control_character(text):
        raise ValueError("описание содержит управляющий символ")
    if not has_visible_character(text):
        raise ValueError("в описании нет ни одного видимого символа")
    return text


class OperationCreateRequest(BaseModel):
    """Тело создания операции: сумма, тип, группа и необязательные описание и дата."""

    # `extra="ignore"`: неизвестные поля отбрасываются — счёт задаётся путём, идентификатор,
    # автора и метки назначает сервер, подменить их через тело нельзя.
    model_config = ConfigDict(extra="ignore")

    amount: str = Field(
        pattern=AMOUNT_PATTERN,
        description=(
            "Сумма: строка из 1–8 цифр, точки и ровно двух цифр («1234.56»), больше нуля. "
            "Число JSON не принимается."
        ),
    )
    type: OperationType = Field(description="Тип операции: `income` — доход, `expense` — расход.")
    description: str | None = Field(
        default=None,
        max_length=MAX_DESCRIPTION_LENGTH,
        description=(
            "Описание — до 255 символов, в одну строку. Пробелы по краям отбрасываются; "
            "`null` и пустая строка означают «без описания»."
        ),
    )
    date: datetime.date | None = Field(
        default=None,
        description=(
            "Календарная дата `ГГГГ-ММ-ДД`. Обязательна для групп «Куплено» и "
            "«Запланировано»; для «Кандидат» может быть `null`."
        ),
    )
    group: OperationGroup = Field(
        description=(
            "Группа: `purchased` — «Куплено» (считается в балансе), `planned` — "
            "«Запланировано» (считается в прогнозе), `candidate` — «Кандидат» (не считается)."
        ),
    )

    # Общие с телом изменения валидаторы полей (определены в модуле).
    _check_amount = field_validator("amount", mode="after")(amount_is_positive)
    _check_date = field_validator("date", mode="before")(date_is_calendar_date_text)
    _check_description = field_validator("description", mode="before")(description_is_single_line)

    @model_validator(mode="after")
    def _dated_groups_need_a_date(self) -> "OperationCreateRequest":
        """«Куплено» и «Запланировано» не бывают без даты: правило выводится из одного
        запроса, поэтому проверяется схемой — ответ стандартный 422-список по `["body"]`."""
        if self.group in DATED_GROUPS and self.date is None:
            raise ValueError("операциям в группах «Куплено» и «Запланировано» нужна дата")
        return self


class OperationUpdateRequest(BaseModel):
    """Тело изменения операции: только перечисленные поля; отсутствующее поле не меняется."""

    model_config = ConfigDict(extra="ignore")

    # `SkipJsonSchema[None]`: поле необязательное, но `null` не допускает ни контракт, ни
    # проверка — `null` отвергает сам тип поля (422 по расположению поля). Умолчание
    # записано через `cast`: mypy сверяет `default` с аннотацией поля.
    amount: Annotated[str, SkipJsonSchema[None]] = Field(
        default=cast("Any", None),
        pattern=AMOUNT_PATTERN,
        description=(
            "Новая сумма: строка из 1–8 цифр, точки и ровно двух цифр («1234.56»), больше "
            "нуля. Опустите поле, чтобы не менять сумму; пустое значение отвергается."
        ),
    )
    type: Annotated[OperationType, SkipJsonSchema[None]] = Field(
        default=cast("Any", None),
        description=(
            "Новый тип: `income` — доход, `expense` — расход. Опустите поле, чтобы не менять "
            "тип; пустое значение отвергается."
        ),
    )
    description: str | None = Field(
        default=None,
        max_length=MAX_DESCRIPTION_LENGTH,
        description=(
            "Новое описание — до 255 символов, в одну строку; `null` и пустая строка "
            "очищают описание."
        ),
    )
    date: datetime.date | None = Field(
        default=None,
        description=(
            "Новая календарная дата `ГГГГ-ММ-ДД`; `null` очищает дату. Для групп «Куплено» "
            "и «Запланировано» очистка даты — 422."
        ),
    )
    group: Annotated[OperationGroup, SkipJsonSchema[None]] = Field(
        default=cast("Any", None),
        description=(
            "Новая группа: `purchased` — «Куплено», `planned` — «Запланировано», "
            "`candidate` — «Кандидат». Опустите поле, чтобы не менять группу; пустое "
            "значение отвергается."
        ),
    )

    # Те же валидаторы полей, что при создании: «значения полей подчиняются правилам
    # создания».
    _check_amount = field_validator("amount", mode="after")(amount_is_positive)
    _check_date = field_validator("date", mode="before")(date_is_calendar_date_text)
    _check_description = field_validator("description", mode="before")(description_is_single_line)


class OperationTransitionRequest(BaseModel):
    """Тело перехода между группами: только цель."""

    model_config = ConfigDict(extra="ignore")

    to: Literal["planned", "purchased"] = Field(
        description=(
            "Цель перехода: `planned` — из «Кандидат» в «Запланировано», `purchased` — из "
            "«Запланировано» в «Куплено». Иной переход — 422."
        ),
    )


class OperationResponse(BaseModel):
    """Операция в теле ответа — элемент списка, ответ создания, изменения и перехода."""

    # Все поля обязательные и без значений по умолчанию: ответ строится целиком. `amount` —
    # с шаблоном суммы: FastAPI проверяет ответ по схеме, и число вместо строки стало бы
    # ошибкой сервера, а не неверным контрактом.
    id: UUID = Field(description="Идентификатор операции (UUID).")
    amount: str = Field(
        pattern=AMOUNT_PATTERN,
        description=(
            "Сумма — каноническая строка с двумя знаками («1234.56», без ведущих нулей). "
            "Знак задаёт тип: расход уменьшает баланс, доход увеличивает."
        ),
    )
    type: OperationType = Field(description="Тип операции: `income` — доход, `expense` — расход.")
    description: str | None = Field(description="Описание; `null` — без описания.")
    date: datetime.date | None = Field(
        description="Календарная дата операции `ГГГГ-ММ-ДД`; `null` — только у «Кандидат»."
    )
    group: OperationGroup = Field(
        description=(
            "Группа: `purchased` — «Куплено» (считается в балансе), `planned` — "
            "«Запланировано» (считается в прогнозе), `candidate` — «Кандидат» (не считается)."
        ),
    )
    created_at: datetime.datetime = Field(
        description="Момент создания операции (ISO 8601, UTC); не меняется."
    )


class OperationListResponse(RootModel[list[OperationResponse]]):
    """Операции счёта: по убыванию даты, при равной дате — по убыванию времени создания,
    без даты — в конце."""


class AccountBalancesResponse(BaseModel):
    """Итоги счёта в минорных единицах — десятичными строками с двумя знаками."""

    balance: str = Field(
        pattern=BALANCE_PATTERN,
        description=(
            "Баланс: доходы минус расходы по купленным операциям. Отрицательный — со знаком `-`."
        ),
    )
    projected_balance: str = Field(
        pattern=BALANCE_PATTERN,
        description=(
            "Прогноз: `balance` плюс доходы минус расходы по запланированным операциям. "
            "Кандидаты не учитываются."
        ),
    )
