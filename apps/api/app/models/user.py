"""Пользователь приложения: модель таблицы `users` и создание-обновление при входе."""

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, String, Uuid, func
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class User(Base):
    """Пользователь, вошедший в Telegram Mini App.

    `telegram_id` уникален и определяет пользователя при входе; `id` — идентификатор,
    под которым на него ссылаются остальные таблицы и токен доступа.
    """

    __tablename__ = "users"

    # `Uuid` переносим между СУБД: в SQLite хранится как CHAR(32), в JSON уходит строкой.
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # Идентификатор пользователя Telegram не помещается в 32 бита (до 52 значащих бит).
    telegram_id: Mapped[int] = mapped_column(BigInteger, unique=True)
    name: Mapped[str] = mapped_column(String(255))
    # Метки времени задаёт база (`CURRENT_TIMESTAMP`); `updated_at` меняет `upsert_user`.
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


async def upsert_user(session: AsyncSession, *, telegram_id: int, name: str) -> uuid.UUID:
    """Создаёт пользователя с таким `telegram_id` или обновляет его имя; возвращает `id`.

    Один оператор SQLite `INSERT … ON CONFLICT DO UPDATE`: уникальное ограничение —
    единственный арбитр, поэтому при любой гонке остаётся одна строка, а все
    конкурирующие запросы получают один и тот же `id`. `RETURNING` избавляет от
    повторного `SELECT`. Сессию не фиксирует — это делает маршрут.
    """
    statement = (
        sqlite_insert(User)
        .values(telegram_id=telegram_id, name=name)
        .on_conflict_do_update(
            index_elements=[User.telegram_id],
            set_={"name": name, "updated_at": func.now()},
        )
        .returning(User.id)
    )
    return (await session.execute(statement)).scalar_one()
