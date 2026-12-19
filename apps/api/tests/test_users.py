"""Тесты `upsert_user`: создание и обновление пользователя без HTTP."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, update
from sqlalchemy.exc import StatementError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import MAX_NAME_LENGTH, User, fit_name, upsert_user
from tests.helpers import app_session, running
from tests.telegram import unique_telegram_id

# Идентификаторы пользователя Telegram: за пределами 32 бит и на границе 52 значащих бит.
LARGE_TELEGRAM_IDS = [2**32, 2**52 - 1]
LONG_AGO = datetime(2000, 1, 1, tzinfo=UTC)
UTC_OFFSET = timedelta(0)


async def count_users(session: AsyncSession, telegram_id: int) -> int:
    statement = select(func.count()).select_from(User).where(User.telegram_id == telegram_id)
    return (await session.execute(statement)).scalar_one()


async def test_first_call_creates_user_and_returns_uuid(app: FastAPI) -> None:
    """Сценарий «Первый вход»: новый `telegram_id` получает строку, а вызов — `id` (UUID)."""
    telegram_id = unique_telegram_id()

    async with running(app), app_session(app) as session:
        user_id = await upsert_user(session, telegram_id=telegram_id, name="Иван Петров")
        await session.commit()

        assert isinstance(user_id, uuid.UUID)
        assert await count_users(session, telegram_id) == 1
        stored = await session.get(User, user_id)
        assert stored is not None
        assert stored.id == user_id
        assert stored.telegram_id == telegram_id
        assert stored.name == "Иван Петров"


async def test_timestamps_are_aware_and_utc(app: FastAPI) -> None:
    """Метки времени читаются осознанными, с нулевым смещением (UTC), и равны моменту записи:
    SQLite хранит дату без зоны, а `UTCDateTime` возвращает её при чтении."""
    telegram_id = unique_telegram_id()
    before = datetime.now(UTC)

    async with running(app), app_session(app) as session:
        user_id = await upsert_user(session, telegram_id=telegram_id, name="Иван Петров")
        await session.commit()
        after = datetime.now(UTC)

        stored = await session.get(User, user_id)
        assert stored is not None
        for attribute in ("created_at", "updated_at"):
            moment: datetime = getattr(stored, attribute)
            assert moment.tzinfo is not None, attribute
            assert moment.utcoffset() == UTC_OFFSET, attribute
            assert before <= moment <= after, attribute


async def test_naive_timestamp_is_rejected(app: FastAPI) -> None:
    """Наивная дата — ошибка записи: наивное локальное время хранилось бы как будто UTC."""
    telegram_id = unique_telegram_id()

    async with running(app), app_session(app) as session:
        user_id = await upsert_user(session, telegram_id=telegram_id, name="Иван Петров")
        await session.commit()

        with pytest.raises(StatementError, match="tz-aware"):
            await session.execute(
                update(User).where(User.id == user_id).values(created_at=datetime(2000, 1, 1))
            )


async def test_upsert_does_not_commit(app: FastAPI) -> None:
    """Фиксирует маршрут: сессия, закрытая без `commit()`, ничего не оставляет в базе."""
    telegram_id = unique_telegram_id()

    async with running(app):
        async with app_session(app) as session:
            await upsert_user(session, telegram_id=telegram_id, name="Иван")

        async with app_session(app) as session:
            assert await count_users(session, telegram_id) == 0


async def test_repeated_call_updates_name_and_keeps_id(app: FastAPI) -> None:
    """Сценарий «Имя изменилось в Telegram»: тот же `id`, новое имя, одна строка."""
    telegram_id = unique_telegram_id()

    async with running(app), app_session(app) as session:
        first = await upsert_user(session, telegram_id=telegram_id, name="Иван Петров")
        await session.commit()
        second = await upsert_user(session, telegram_id=telegram_id, name="Иван Сидоров")
        await session.commit()

        assert second == first
        assert await count_users(session, telegram_id) == 1
        stored = await session.get(User, first)
        assert stored is not None
        assert stored.name == "Иван Сидоров"


async def test_repeated_call_refreshes_updated_at_only(app: FastAPI) -> None:
    """Повторный вход меняет имя и `updated_at`, но не `created_at`."""
    telegram_id = unique_telegram_id()

    async with running(app), app_session(app) as session:
        user_id = await upsert_user(session, telegram_id=telegram_id, name="Иван Петров")
        await session.commit()
        # Метки стираются в прошлое: станет видно, какую из них обновляет повторный вход.
        await session.execute(
            update(User).where(User.id == user_id).values(created_at=LONG_AGO, updated_at=LONG_AGO)
        )
        await session.commit()
        before = datetime.now(UTC)

        await upsert_user(session, telegram_id=telegram_id, name="Иван Сидоров")
        await session.commit()
        after = datetime.now(UTC)

        stored = await session.get(User, user_id)
        assert stored is not None
        assert stored.created_at == LONG_AGO
        assert stored.updated_at is not None
        assert stored.updated_at.tzinfo is not None
        assert before <= stored.updated_at <= after


def test_fit_name_truncates_by_code_points() -> None:
    """Предел — кодовые точки, а не байты: 255 кириллических букв (510 байт в UTF-8) —
    это 255 символов."""
    long_name = "Я" * (MAX_NAME_LENGTH + 1)

    assert fit_name(long_name) == "Я" * MAX_NAME_LENGTH
    assert len(fit_name(long_name).encode("utf-8")) == 2 * MAX_NAME_LENGTH
    assert fit_name("Иван Петров") == "Иван Петров"


@pytest.mark.parametrize("name", ["Я" * 300, "Я" * 255 + "́", "😀" * 260])
async def test_long_name_is_truncated_to_column_width(app: FastAPI, name: str) -> None:
    """Сценарий «Длинное имя» на уровне записи: SQLite не проверяет ширину `VARCHAR(255)`,
    поэтому предел держит `upsert_user` — при создании и при обновлении."""
    telegram_id = unique_telegram_id()

    async def stored_name(session: AsyncSession, user_id: uuid.UUID) -> str:
        """Имя из базы, а не из карты идентичности сессии (объекты в ней не обновляются)."""
        return (await session.execute(select(User.name).where(User.id == user_id))).scalar_one()

    async with running(app), app_session(app) as session:
        user_id = await upsert_user(session, telegram_id=telegram_id, name=name)
        await session.commit()
        assert await stored_name(session, user_id) == name[:MAX_NAME_LENGTH]

        await upsert_user(session, telegram_id=telegram_id, name="Я" * (MAX_NAME_LENGTH + 50))
        await session.commit()
        assert await stored_name(session, user_id) == "Я" * MAX_NAME_LENGTH


@pytest.mark.parametrize("telegram_id", LARGE_TELEGRAM_IDS)
async def test_large_telegram_id_is_stored_exactly(app: FastAPI, telegram_id: int) -> None:
    """Сценарий «Большой идентификатор»: `id` длиной 52 бит читается из базы без изменений."""
    async with running(app), app_session(app) as session:
        user_id = await upsert_user(session, telegram_id=telegram_id, name="Иван")
        await session.commit()

        stored = await session.get(User, user_id)

        assert stored is not None
        assert stored.telegram_id == telegram_id


async def test_parallel_first_logins_create_a_single_user(app: FastAPI) -> None:
    """Сценарий «Параллельные входы»: 12 одновременных вызовов с новым `telegram_id`
    дают один `id` и одну строку — уникальное ограничение остаётся единственным арбитром."""
    telegram_id = unique_telegram_id()

    async def login(index: int) -> uuid.UUID:
        async with app_session(app) as session:
            user_id = await upsert_user(session, telegram_id=telegram_id, name=f"Имя {index}")
            await session.commit()
            return user_id

    async with running(app):
        user_ids = await asyncio.gather(*(login(index) for index in range(12)))

        assert len(user_ids) == 12
        assert len(set(user_ids)) == 1
        async with app_session(app) as session:
            assert await count_users(session, telegram_id) == 1
