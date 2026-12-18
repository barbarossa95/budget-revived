"""Декларативный базовый класс всех моделей."""

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Общий `Base`: его метаданные используют миграции Alembic и приложение."""
