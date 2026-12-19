"""Пользователь приложения: модель таблицы `users` и создание-обновление при входе."""

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, String, Uuid
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, utc_now

# Ширина колонки `name`. SQLite не проверяет длину `VARCHAR(255)`, поэтому предел держит
# код: схема заглушки входа — при вводе, `fit_name` — при записи (данные Telegram
# подписаны, и чрезмерно длинное имя нельзя «вернуть отправителю» — оно усекается).
MAX_NAME_LENGTH = 255


def fit_name(name: str) -> str:
    """Усекает имя до ширины колонки — по кодовым точкам, а не по байтам: 255 кириллических
    букв занимают в UTF-8 510 байт, но это 255 символов."""
    return name[:MAX_NAME_LENGTH]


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
    name: Mapped[str] = mapped_column(String(MAX_NAME_LENGTH))
    # Метки времени — осознанные (UTC) и задаются в Python, а не базой: SQLite хранит дату
    # без зоны и вернул бы наивную. `UTCDateTime` снимает зону при записи и возвращает её
    # при чтении.
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)
    # `onupdate` срабатывает в UPDATE без явного значения; в `INSERT … ON CONFLICT DO
    # UPDATE` значение задаёт `upsert_user`.
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now)


async def upsert_user(session: AsyncSession, *, telegram_id: int, name: str) -> uuid.UUID:
    """Создаёт пользователя с таким `telegram_id` или обновляет его имя; возвращает `id`.

    Один оператор SQLite `INSERT … ON CONFLICT DO UPDATE`: уникальное ограничение —
    единственный арбитр, поэтому при любой гонке остаётся одна строка, а все
    конкурирующие запросы получают один и тот же `id`. `RETURNING` избавляет от
    повторного `SELECT`. Сессию не фиксирует — это делает маршрут. Имя усекается до
    ширины колонки: функция — единственная запись в таблицу, и именно она
    гарантирует предел, которого SQLite не проверяет.
    """
    statement = (
        sqlite_insert(User)
        .values(telegram_id=telegram_id, name=fit_name(name))
        .on_conflict_do_update(
            index_elements=[User.telegram_id],
            set_={"name": fit_name(name), "updated_at": utc_now()},
        )
        .returning(User.id)
    )
    return (await session.execute(statement)).scalar_one()
