"""Счёт пользователя: модель таблицы `accounts`, роль пользователя в счёте, условия
владения и видимости, доступ к данным (список, переименование, удаление), таблица
доступа участников `account_shares` и доступ к участникам счёта."""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, cast

from sqlalchemy import (
    ColumnElement,
    ForeignKey,
    String,
    Uuid,
    delete,
    or_,
    select,
    update,
)
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, utc_now
from app.models.user import User

# Ширина колонки `name`. SQLite не проверяет длину `VARCHAR(100)`, поэтому предел держит
# схема запроса (`AccountNameRequest`) — единственный путь записи имени в таблицу.
MAX_ACCOUNT_NAME_LENGTH = 100

# Роль пользователя в счёте. Роль не хранится: она следует из двух идентификаторов
# (`role_of`) и не требует синхронизации при изменении состава участников.
AccountRole = Literal["owner", "member"]


class Account(Base):
    """Счёт — контейнер операций семейного учёта («Наличные», «Карта»).

    `owner_id` — пользователь, которым счёт создан; он единственный управляет счётом
    (переименование, удаление, приглашения, участники). Участникам счёта он виден, но
    управление им недоступно. Метки времени — осознанные (UTC) и задаются в Python,
    а не базой: как у `users`.
    """

    __tablename__ = "accounts"

    # `Uuid` переносим между СУБД: в SQLite хранится как CHAR(32), в JSON уходит строкой.
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(MAX_ACCOUNT_NAME_LENGTH))
    # Внешний ключ по имени таблицы. `ondelete="CASCADE"`:
    # счёт не остаётся без владельца — удаление пользователя удаляет и его счета.
    # `index=True` (`ix_accounts_owner_id`): каждый список счетов фильтруется по владельцу.
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)
    # `onupdate` срабатывает в UPDATE без явного значения; в операторе переименования
    # значение задаёт `rename_owned_account`.
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now)


class AccountShare(Base):
    """Запись доступа «пользователь — участник счёта» (таблица `account_shares`).

    Составной первичный ключ `(account_id, user_id)` (`pk_account_shares`): участник
    входит в счёт ровно один раз — на нём работает идемпотентная вставка при
    присоединении (`add_account_member`). `created_at` — момент присоединения.
    Оба внешних ключа с каскадом: удаление счёта снимает его доступы, удаление
    пользователя — его записи доступа.
    """

    __tablename__ = "account_shares"

    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True
    )
    # `index=True` (`ix_account_shares_user_id`): условие видимости ищет счета по
    # `user_id` — правой части составного ключа.
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)


@dataclass(frozen=True)
class AccountMember:
    """Участник счёта в списке участников: владелец или пользователь с доступом."""

    user_id: uuid.UUID
    name: str
    role: AccountRole
    joined_at: datetime


def role_of(owner_id: uuid.UUID, user_id: uuid.UUID) -> AccountRole:
    """Роль пользователя в счёте: `owner` — владелец, `member` — участник с совместным
    доступом."""
    return "owner" if owner_id == user_id else "member"


def owned_by(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Условие «счёт принадлежит пользователю».

    Правило продукта: управлять счётом может только владелец. Операторы записи
    фильтруются этим условием, поэтому исход (свой счёт или нет) решается одним
    оператором — без окна между чтением и записью.
    """
    return Account.owner_id == user_id


def visible_to(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Условие «счёт виден пользователю» — единственное место, где решается видимость.

    Видны собственные счета (`owned_by`) и счета, к которым предоставлен совместный
    доступ (есть запись в `account_shares`). Видимость не даёт права управления:
    операторы записи счетов остаются на `owned_by`.
    """
    return or_(
        owned_by(user_id),
        Account.id.in_(select(AccountShare.account_id).where(AccountShare.user_id == user_id)),
    )


def is_owned_by(account: Account, user_id: uuid.UUID) -> bool:
    """Принадлежит ли счёт пользователю — единственное сравнение `owner_id` в Python.

    Его используют проверки доступа маршрутов (403 владельца, 409 при присоединении
    к своему счёту, 422 при удалении владельца из участников).
    """
    return account.owner_id == user_id


async def find_visible_account(
    session: AsyncSession, *, account_id: uuid.UUID, user_id: uuid.UUID
) -> Account | None:
    """Счёт по идентификатору, если он виден пользователю; иначе `None`.

    Не существует и недоступен — один и тот же исход (`None`): вызывающий маршрут
    отвечает одинаковым 404, не раскрывая существование счёта.
    """
    statement = select(Account).where(Account.id == account_id, visible_to(user_id))
    return (await session.execute(statement)).scalar_one_or_none()


async def list_visible_accounts(session: AsyncSession, *, user_id: uuid.UUID) -> Sequence[Account]:
    """Счета, видимые пользователю, — по возрастанию времени создания, при равном — по `id`.

    Порядок детерминирован: время создания с микросекундами может совпасть у счетов,
    созданных параллельно, — тогда порядок задаёт идентификатор. Общий счёт занимает
    место по времени создания самого счёта, а не момента присоединения.
    """
    statement = select(Account).where(visible_to(user_id)).order_by(Account.created_at, Account.id)
    return (await session.execute(statement)).scalars().all()


async def rename_owned_account(
    session: AsyncSession, *, account_id: uuid.UUID, user_id: uuid.UUID, name: str
) -> tuple[uuid.UUID, datetime] | None:
    """Переименовывает счёт, принадлежащий пользователю; возвращает `(owner_id, created_at)`.

    Один оператор `UPDATE … WHERE id = ? AND <принадлежит пользователю> RETURNING`:
    строка не найдена — счёт не существует или не принадлежит пользователю, и возвращается
    `None`; по `RETURNING` маршрут строит ответ без повторного чтения. `updated_at`
    задаётся явно, как в `upsert_user`. Сессию не фиксирует — это делает маршрут.
    """
    statement = (
        update(Account)
        .where(Account.id == account_id, owned_by(user_id))
        .values(name=name, updated_at=utc_now())
        .returning(Account.owner_id, Account.created_at)
    )
    renamed = (await session.execute(statement)).first()
    if renamed is None:
        return None
    owner_id, created_at = renamed
    return owner_id, created_at


async def delete_owned_account(
    session: AsyncSession, *, account_id: uuid.UUID, user_id: uuid.UUID
) -> int:
    """Удаляет счёт, принадлежащий пользователю; возвращает число удалённых строк.

    Один оператор `DELETE … WHERE id = ? AND <принадлежит пользователю>`: 1 — счёт
    удалён, 0 — он не существует, не принадлежит пользователю или уже удалён.
    Приглашения и записи доступа счёта снимает база (`ON DELETE CASCADE`). Сессию
    не фиксирует — это делает маршрут.
    """
    statement = delete(Account).where(Account.id == account_id, owned_by(user_id))
    # `AsyncSession.execute` типизирован как `Result`, но без потоковой передачи
    # (`.stream()`) возвращает буферизованный `CursorResult` — у него есть `rowcount`.
    deleted = cast("CursorResult[Any]", await session.execute(statement))
    return deleted.rowcount


async def list_account_members(
    session: AsyncSession, *, account: Account
) -> Sequence[AccountMember]:
    """Владелец и участники счёта: владелец первым, далее — по времени присоединения,
    при равном — по возрастанию `user_id`.

    У владельца `joined_at` — момент создания счёта: поле не бывает пустым, а запись
    доступа может появиться только после счёта. Имена — текущие имена пользователей
    (`users`), а не копия на момент присоединения.
    """
    owner_id = account.owner_id
    members = [
        AccountMember(
            user_id=owner_id,
            name=(await session.execute(select(User.name).where(User.id == owner_id))).scalar_one(),
            role=role_of(owner_id, owner_id),
            joined_at=account.created_at,
        )
    ]
    statement = (
        select(AccountShare.user_id, User.name, AccountShare.created_at)
        .join(User, User.id == AccountShare.user_id)
        .where(AccountShare.account_id == account.id)
        .order_by(AccountShare.created_at, AccountShare.user_id)
    )
    shares = (await session.execute(statement)).all()
    members.extend(
        AccountMember(
            user_id=user_id, name=name, role=role_of(owner_id, user_id), joined_at=joined_at
        )
        for user_id, name, joined_at in shares
    )
    return members


async def add_account_member(
    session: AsyncSession, *, account_id: uuid.UUID, user_id: uuid.UUID, now: datetime
) -> bool:
    """Делает пользователя участником счёта; `True` — запись добавлена, `False` — он уже
    участник.

    Один оператор SQLite `INSERT … ON CONFLICT DO NOTHING` по составному первичному
    ключу: при конкурентных присоединениях ошибок уникальности не бывает, а существовавшая
    запись не трогается — `created_at` (время присоединения) участника не меняется.
    Сессию не фиксирует — это делает маршрут.
    """
    statement = (
        sqlite_insert(AccountShare)
        .values(account_id=account_id, user_id=user_id, created_at=now)
        .on_conflict_do_nothing(index_elements=[AccountShare.account_id, AccountShare.user_id])
    )
    inserted = cast("CursorResult[Any]", await session.execute(statement))
    return inserted.rowcount == 1


async def remove_account_member(
    session: AsyncSession, *, account_id: uuid.UUID, user_id: uuid.UUID
) -> int:
    """Удаляет пользователя из участников счёта; возвращает число удалённых строк.

    Один оператор `DELETE … WHERE account_id = ? AND user_id = ?`: 1 — участник удалён,
    0 — он не участник этого счёта, уже удалён или не существует. Сессию не фиксирует —
    это делает маршрут (вместе с отзывом приглашений счёта).
    """
    statement = delete(AccountShare).where(
        AccountShare.account_id == account_id, AccountShare.user_id == user_id
    )
    deleted = cast("CursorResult[Any]", await session.execute(statement))
    return deleted.rowcount
