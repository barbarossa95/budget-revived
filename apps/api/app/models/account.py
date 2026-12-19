"""Счёт пользователя: модель таблицы `accounts`, роль пользователя в счёте, условия
владения и видимости и доступ к данным (список, переименование, удаление)."""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Any, Literal, cast

from sqlalchemy import ColumnElement, ForeignKey, String, Uuid, delete, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, utc_now

# Ширина колонки `name`. SQLite не проверяет длину `VARCHAR(100)`, поэтому предел держит
# схема запроса (`AccountNameRequest`) — единственный путь записи имени в таблицу.
MAX_ACCOUNT_NAME_LENGTH = 100

# Роль пользователя в счёте. Роль не хранится: она следует из двух идентификаторов
# (`role_of`) и не требует синхронизации, когда появится совместный доступ.
AccountRole = Literal["owner", "member"]


class Account(Base):
    """Счёт — контейнер операций семейного учёта («Наличные», «Карта»).

    `owner_id` — пользователь, которым счёт создан; он единственный управляет счётом.
    Метки времени — осознанные (UTC) и задаются в Python, а не базой: как у `users`.
    """

    __tablename__ = "accounts"

    # `Uuid` переносим между СУБД: в SQLite хранится как CHAR(32), в JSON уходит строкой.
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(MAX_ACCOUNT_NAME_LENGTH))
    # Внешний ключ по имени таблицы: модуль не импортирует `user.py`. `ondelete="CASCADE"`:
    # счёт не остаётся без владельца — удаление пользователя удаляет и его счета.
    # `index=True` (`ix_accounts_owner_id`): каждый список счетов фильтруется по владельцу.
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)
    # `onupdate` срабатывает в UPDATE без явного значения; в операторе переименования
    # значение задаёт `rename_owned_account`.
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now)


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

    Сейчас видны только собственные счета, поэтому условие выражено через `owned_by`;
    совместный доступ расширит его, не меняя операторов записи.
    """
    return owned_by(user_id)


async def list_visible_accounts(session: AsyncSession, *, user_id: uuid.UUID) -> Sequence[Account]:
    """Счета, видимые пользователю, — по возрастанию времени создания, при равном — по `id`.

    Порядок детерминирован: время создания с микросекундами может совпасть у счетов,
    созданных параллельно, — тогда порядок задаёт идентификатор.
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
    Сессию не фиксирует — это делает маршрут.
    """
    statement = delete(Account).where(Account.id == account_id, owned_by(user_id))
    # `AsyncSession.execute` типизирован как `Result`, но без потоковой передачи
    # (`.stream()`) возвращает буферизованный `CursorResult` — у него есть `rowcount`.
    deleted = cast("CursorResult[Any]", await session.execute(statement))
    return deleted.rowcount
