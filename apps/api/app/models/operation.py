"""Операция счёта: модель таблицы `operations`, константы типа и группы, функции суммы
(строка JSON ↔ целые минорные единицы), условие видимости счёта операции и доступ к данным
(список, балансы, поиск, изменение, переход между группами, удаление)."""

import datetime
import uuid
from collections.abc import Mapping, Sequence
from typing import Any, Literal, cast

from sqlalchemy import (
    CheckConstraint,
    ColumnElement,
    Date,
    ForeignKey,
    Index,
    Integer,
    String,
    Uuid,
    case,
    delete,
    func,
    select,
    update,
)
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.models.account import Account, visible_to
from app.models.base import Base, UTCDateTime, utc_now

OperationType = Literal["income", "expense"]
OperationGroup = Literal["purchased", "planned", "candidate"]

# Группы, для которых дата обязательна («Куплено», «Запланировано»); «Кандидат» может быть
# без даты. Правило держат схема запроса и проверочное ограничение `ck_operations_date`.
DATED_GROUPS = ("purchased", "planned")
# Верхняя граница суммы — 99 999 999,99 в минорных единицах: семейному бюджету в одной
# валюте хватает с избытком, а сумма любого числа операций остаётся в 64-битном целом.
MAX_AMOUNT_MINOR = 9_999_999_999
# Ширина колонки `description`. SQLite не проверяет длину `VARCHAR(255)`, поэтому предел
# держит схема запроса — единственный путь записи описания в таблицу.
MAX_DESCRIPTION_LENGTH = 255


def amount_minor(amount: str) -> int:
    """Строка суммы вида `"1234.56"` → целые минорные единицы (`123456`).

    Формат строки уже проверен схемой запроса (шаблон `AMOUNT_PATTERN`): целая часть из
    цифр, точка и ровно две цифры дробной части.
    """
    whole, _, fraction = amount.partition(".")
    return int(whole) * 100 + int(fraction)


def format_amount(minor: int) -> str:
    """Целые минорные единицы → строка суммы с двумя знаками: `123456 → "1234.56"`,
    `-5 → "-0.05"`, `0 → "0.00"` — каноническая форма ответов (без ведущих нулей)."""
    sign = "-" if minor < 0 else ""
    whole, fraction = divmod(abs(minor), 100)
    return f"{sign}{whole}.{fraction:02d}"


def local_today() -> datetime.date:
    """Календарная дата сервера в его локальной зоне — «сегодня» для кандидата без даты,
    который переводится в запланированные."""
    return datetime.datetime.now().date()


class Operation(Base):
    """Операция счёта — доход или расход с описанием, датой и группой (таблица `operations`).

    Группы: `purchased` — «Куплено» (считается в балансе), `planned` — «Запланировано»
    (считается в прогнозе), `candidate` — «Кандидат» (не считается нигде). Купленная и
    запланированная операция имеют дату, кандидат может быть без даты. Колонка группы
    названа `op_group`: `group` — зарезервированное слово SQL, которое не экранируется
    внутри текста проверочного ограничения; в JSON поле называется `group`.
    """

    __tablename__ = "operations"

    # Проверочные ограничения — единственный арбитр на уровне базы: прямой SQL и гонки не
    # могут записать нулевую или слишком большую сумму, неизвестный тип или группу, а также
    # оставить купленную или запланированную операцию без даты. Имена — по соглашению `Base`.
    # Индекс безымянный (`Index(None, …)`): первый позиционный аргумент считается именем.
    # `(account_id, date, created_at)` обслуживает список (фильтр по счёту и порядок) и
    # балансы (фильтр по счёту); первый столбец нужен и каскаду при удалении счёта.
    __table_args__ = (
        CheckConstraint(f"0 < amount_minor AND amount_minor <= {MAX_AMOUNT_MINOR}", name="amount"),
        CheckConstraint("type IN ('income', 'expense')", name="type"),
        CheckConstraint("op_group IN ('purchased', 'planned', 'candidate')", name="op_group"),
        CheckConstraint("date IS NOT NULL OR op_group = 'candidate'", name="date"),
        Index(None, "account_id", "date", "created_at"),
    )

    # `Uuid` переносим между СУБД: в SQLite хранится как CHAR(32), в JSON уходит строкой.
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # Счёт операции. `ondelete="CASCADE"`: удаление счёта одним оператором снимает и его
    # операции (внешние ключи включены на каждом соединении движка приложения).
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"))
    # Сумма в целых минорных единицах: копейки хранятся точно, в JSON уходят строкой.
    amount_minor: Mapped[int] = mapped_column(Integer)
    # Ширина — по самому длинному значению (`expense`).
    type: Mapped[str] = mapped_column(String(7))
    description: Mapped[str | None] = mapped_column(String(MAX_DESCRIPTION_LENGTH))
    # Календарная дата `ГГГГ-ММ-ДД` или `NULL` (только у кандидата); в SQLite хранится
    # текстом, который сортируется лексикографически как дата.
    date: Mapped[datetime.date | None] = mapped_column(Date)
    # Ширина — по самому длинному значению (`candidate`).
    op_group: Mapped[str] = mapped_column(String(9))
    # Автор операции — служебная информация, в ответы не входит. `ondelete="SET NULL"`, а не
    # каскад: удаление пользователя-участника не должно стирать внесённые им расходы из
    # чужого семейного счёта. `RESTRICT` отвергнут — он блокировал бы удаление пользователя.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    # Метки времени — осознанные (UTC) и задаются в Python, а не базой: как у `users` и
    # `accounts`. `updated_at` меняют функции записи явным значением.
    created_at: Mapped[datetime.datetime] = mapped_column(UTCDateTime, default=utc_now)
    updated_at: Mapped[datetime.datetime] = mapped_column(
        UTCDateTime, default=utc_now, onupdate=utc_now
    )


def in_visible_account(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Условие «операция лежит в счёте, видимом пользователю».

    Подзапрос на единственном выражении видимости `visible_to` (владелец или участник).
    Входит в каждый оператор к операции — в `SELECT` чтения и в `WHERE` записи, — поэтому
    удалённый участник и посторонний не находят операцию ни чтением, ни записью, а
    несуществующая и недоступная операция неразличимы (0 строк).
    """
    return Operation.account_id.in_(select(Account.id).where(visible_to(user_id)))


async def list_operations(
    session: AsyncSession,
    *,
    account_id: uuid.UUID,
    user_id: uuid.UUID,
    group: OperationGroup | None = None,
) -> Sequence[Operation]:
    """Операции счёта, видимого пользователю, — по убыванию даты, при равной дате — по
    убыванию времени создания, затем по убыванию `id`; операции без даты — в конце.
    Необязательный фильтр — по группе. Условие видимости входит в само чтение: если доступ
    отозван между проверкой счёта и чтением, возвращается пустой список, а не данные счёта.
    """
    conditions: list[ColumnElement[bool]] = [
        Operation.account_id == account_id,
        in_visible_account(user_id),
    ]
    if group is not None:
        conditions.append(Operation.op_group == group)
    statement = (
        select(Operation)
        .where(*conditions)
        .order_by(
            Operation.date.desc().nulls_last(),
            Operation.created_at.desc(),
            Operation.id.desc(),
        )
    )
    return (await session.execute(statement)).scalars().all()


async def account_balances(
    session: AsyncSession, *, account_id: uuid.UUID, user_id: uuid.UUID
) -> tuple[int, int]:
    """`(balance, projected_balance)` счёта в целых минорных единицах — одним оператором.

    `balance` — доходы минус расходы группы «Куплено»; `projected_balance` — то же с
    группой «Запланировано». Кандидаты дают `NULL` в обеих суммах и не учитываются;
    `COALESCE` превращает пустой счёт (или счёт, который пользователю не виден) в `(0, 0)`.
    Суммы — целые, без округления. Сессию не фиксирует — читает.
    """
    signed = case(
        (Operation.type == "income", Operation.amount_minor), else_=-Operation.amount_minor
    )
    purchased = func.coalesce(func.sum(case((Operation.op_group == "purchased", signed))), 0)
    projected = func.coalesce(func.sum(case((Operation.op_group.in_(DATED_GROUPS), signed))), 0)
    statement = select(purchased, projected).where(
        Operation.account_id == account_id, in_visible_account(user_id)
    )
    balance, projected_balance = (await session.execute(statement)).one()
    return int(balance), int(projected_balance)


async def find_visible_operation(
    session: AsyncSession, *, operation_id: uuid.UUID, user_id: uuid.UUID
) -> Operation | None:
    """Операция по идентификатору, если её счёт виден пользователю; иначе `None`.

    Не существует и недоступна — один и тот же исход (`None`).
    """
    statement = select(Operation).where(Operation.id == operation_id, in_visible_account(user_id))
    return (await session.execute(statement)).scalar_one_or_none()


async def update_visible_operation(
    session: AsyncSession,
    *,
    operation_id: uuid.UUID,
    user_id: uuid.UUID,
    values: Mapping[str, object],
    now: datetime.datetime,
) -> Operation | None:
    """Изменяет поля операции в счёте, видимом пользователю; возвращает изменённую операцию.

    Один оператор `UPDATE … WHERE id = ? AND <видимый счёт> RETURNING`: право проверяется
    самой записью, без окна «прочитал — проверил — записал». 0 строк — операция не
    существует, недоступна или уже удалена (`None`); по `RETURNING` маршрут строит ответ без
    повторного чтения. `updated_at` задаётся явно (`now`). Сессию не фиксирует — это делает
    маршрут.
    """
    statement = (
        update(Operation)
        .where(Operation.id == operation_id, in_visible_account(user_id))
        .values(**values, updated_at=now)
        .returning(Operation)
    )
    return (await session.execute(statement)).scalar_one_or_none()


async def transition_operation(
    session: AsyncSession,
    *,
    operation_id: uuid.UUID,
    user_id: uuid.UUID,
    expected_group: OperationGroup,
    to: OperationGroup,
    today: datetime.date,
    now: datetime.datetime,
) -> Operation | None:
    """Переводит операцию из группы `expected_group` в группу `to`; возвращает её.

    Один условный оператор без предварительного чтения: `UPDATE … SET op_group = :to,
    date = COALESCE(date, :today), updated_at = :now WHERE id = ? AND op_group = :expected
    AND <видимый счёт> RETURNING`. Условие текущей группы делает переход атомарным
    относительно своего предусловия: повторный или конфликтующий запрос не находит строк.
    `COALESCE` исполняет правило «кандидату без даты ставится сегодняшняя дата»; у
    запланированной операции дата никогда не пуста, поэтому для неё она не меняется.
    0 строк — операция не видна либо переход недопустим (`None`); вызывающий маршрут
    различает исходы одним чтением `find_visible_operation`. Сессию не фиксирует.
    """
    statement = (
        update(Operation)
        .where(
            Operation.id == operation_id,
            Operation.op_group == expected_group,
            in_visible_account(user_id),
        )
        .values(op_group=to, date=func.coalesce(Operation.date, today), updated_at=now)
        .returning(Operation)
    )
    return (await session.execute(statement)).scalar_one_or_none()


async def delete_visible_operation(
    session: AsyncSession, *, operation_id: uuid.UUID, user_id: uuid.UUID
) -> int:
    """Удаляет операцию в счёте, видимом пользователю; возвращает число удалённых строк.

    Один оператор `DELETE … WHERE id = ? AND <видимый счёт>`: 1 — операция удалена,
    0 — она не существует, недоступна пользователю или уже удалена. Сессию не фиксирует —
    это делает маршрут.
    """
    statement = delete(Operation).where(Operation.id == operation_id, in_visible_account(user_id))
    # `AsyncSession.execute` типизирован как `Result`, но без потоковой передачи
    # (`.stream()`) возвращает буферизованный `CursorResult` — у него есть `rowcount`.
    deleted = cast("CursorResult[Any]", await session.execute(statement))
    return deleted.rowcount
