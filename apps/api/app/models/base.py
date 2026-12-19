"""Декларативный базовый класс всех моделей."""

from datetime import UTC, datetime

from sqlalchemy import DateTime, MetaData
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.types import TypeDecorator

# Единые имена ограничений: миграции ссылаются на ограничения однозначно — в том
# числе когда SQLite пересоздаёт таблицу в пакетном режиме (render_as_batch).
NAMING_CONVENTION: dict[str, str] = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}

NAIVE_DATETIME_MESSAGE = "Метка времени должна быть с часовым поясом (tz-aware)."


def utc_now() -> datetime:
    """Текущее время в UTC с часовым поясом — значение по умолчанию для меток времени."""
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator[datetime]):
    """Метка времени, которая в Python всегда с часовым поясом UTC.

    SQLite хранит дату текстом без часового пояса, и штатный тип SQLite в SQLAlchemy
    при чтении возвращает наивную дату — смещение теряется, и `created_at` уходил бы
    в JSON без указания зоны. Поэтому значения по умолчанию задаёт Python (`utc_now`),
    а тип снимает зону только при записи в SQLite (время уже приведено к UTC) и
    возвращает её при чтении. Наивная дата — ошибка: наивное локальное время нельзя
    отличить от UTC, и оно хранилось бы как будто UTC.
    """

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError(NAIVE_DATETIME_MESSAGE)
        value = value.astimezone(UTC)
        # В СУБД с типом «дата со зоной» осознанная дата хранится как есть.
        return value.replace(tzinfo=None) if dialect.name == "sqlite" else value

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        # Наивная дата из SQLite — это UTC; из СУБД со зоной — приводится к UTC.
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class Base(DeclarativeBase):
    """Общий `Base`: его метаданные используют миграции Alembic и приложение."""

    metadata = MetaData(naming_convention=NAMING_CONVENTION)
