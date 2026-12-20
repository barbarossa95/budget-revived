"""Тесты доступа к данным счетов без HTTP: список видимости, переименование и удаление
только своих счетов (независимо от того, как широко задана видимость), роль, метки времени
и каскадное удаление вместе с владельцем."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from sqlalchemy import delete, select, true, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import account as account_model
from app.models.account import (
    Account,
    delete_owned_account,
    list_visible_accounts,
    rename_owned_account,
    role_of,
)
from app.models.user import User, upsert_user
from tests.helpers import UTC_OFFSET, app_session, running
from tests.telegram import unique_telegram_id

LONG_AGO = datetime(2000, 1, 1, tzinfo=UTC)


async def add_user(session: AsyncSession, name: str = "Иван Петров") -> uuid.UUID:
    """Создаёт пользователя прямо в базе (со своим уникальным `telegram_id`) и фиксирует."""
    user_id = await upsert_user(session, telegram_id=unique_telegram_id(), name=name)
    await session.commit()
    return user_id


async def add_account(
    session: AsyncSession,
    *,
    owner_id: uuid.UUID,
    name: str,
    created_at: datetime | None = None,
) -> uuid.UUID:
    """Создаёт счёт напрямую в базе; `created_at` задаётся для проверки порядка списка."""
    account = Account(name=name, owner_id=owner_id)
    if created_at is not None:
        account.created_at = created_at
    session.add(account)
    await session.commit()
    return account.id


async def stored_account(
    session: AsyncSession, account_id: uuid.UUID
) -> tuple[str, datetime, datetime]:
    """Имя и метки счёта из базы — скалярным `SELECT`, а не из карты идентичности сессии:
    после Core-обновления объекты той же сессии не обновляются."""
    statement = select(Account.name, Account.created_at, Account.updated_at).where(
        Account.id == account_id
    )
    name, created_at, updated_at = (await session.execute(statement)).one()
    return name, created_at, updated_at


async def existing_accounts(session: AsyncSession, *account_ids: uuid.UUID) -> set[uuid.UUID]:
    """Те из заданных счетов, что остались в базе (база у тестов общая)."""
    statement = select(Account.id).where(Account.id.in_(account_ids))
    return set((await session.execute(statement)).scalars().all())


async def test_list_returns_only_own_accounts_in_creation_order(app: FastAPI) -> None:
    """Список видимости: только счета владельца — по возрастанию времени создания, при
    равном времени — по возрастанию идентификатора; порядок одинаков при повторном чтении."""
    moment = datetime(2026, 1, 1, tzinfo=UTC)

    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            other_id = await add_user(session, "Пётр Иванов")
            # Чужой счёт создан раньше всех — и всё равно не попадает в список владельца.
            foreign_id = await add_account(
                session, owner_id=other_id, name="Чужой", created_at=moment
            )
            first_id = await add_account(
                session, owner_id=owner_id, name="Первый", created_at=moment + timedelta(seconds=1)
            )
            tied = [
                (
                    await add_account(
                        session,
                        owner_id=owner_id,
                        name=f"Одновременный {index}",
                        created_at=moment + timedelta(seconds=2),
                    ),
                    f"Одновременный {index}",
                )
                for index in range(2)
            ]
            second_id = await add_account(
                session, owner_id=owner_id, name="Второй", created_at=moment + timedelta(seconds=3)
            )

        async with app_session(app) as reader:
            accounts = await list_visible_accounts(reader, user_id=owner_id)
            repeated = await list_visible_accounts(reader, user_id=owner_id)
            other_accounts = await list_visible_accounts(reader, user_id=other_id)

    # Два счёта с одинаковым `created_at` идут по возрастанию `id` — идентификатор
    # сортируется так же, как и в базе (шестнадцатеричная строка фиксированной длины).
    assert [(account.id, account.name) for account in accounts] == [
        (first_id, "Первый"),
        *sorted(tied),
        (second_id, "Второй"),
    ]
    assert len({account_id for account_id, _ in tied}) == 2
    assert [account.id for account in repeated] == [account.id for account in accounts]
    assert [account.id for account in other_accounts] == [foreign_id]
    assert foreign_id not in {account.id for account in accounts}


async def test_rename_of_foreign_or_missing_account_changes_nothing(app: FastAPI) -> None:
    """Чужой и несуществующий счёт переименованию не поддаются: `None`, имя и метки прежние."""
    async with running(app), app_session(app) as session:
        owner_id = await add_user(session)
        other_id = await add_user(session, "Пётр Иванов")
        account_id = await add_account(session, owner_id=owner_id, name="Наличные")
        await session.execute(
            update(Account)
            .where(Account.id == account_id)
            .values(created_at=LONG_AGO, updated_at=LONG_AGO)
        )
        await session.commit()

        async with app_session(app) as writer:
            foreign = await rename_owned_account(
                writer, account_id=account_id, user_id=other_id, name="Чужое имя"
            )
            missing = await rename_owned_account(
                writer, account_id=uuid.uuid4(), user_id=owner_id, name="Имя"
            )
            await writer.commit()

        async with app_session(app) as reader:
            name, created_at, updated_at = await stored_account(reader, account_id)

    assert foreign is None
    assert missing is None
    assert (name, created_at, updated_at) == ("Наличные", LONG_AGO, LONG_AGO)


async def test_rename_of_own_account_changes_name_and_timestamp_only(app: FastAPI) -> None:
    """Свой счёт: возвращаются `(owner_id, created_at)`, имя меняется, `updated_at`
    обновляется, `created_at` остаётся прежней."""
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            account_id = await add_account(session, owner_id=owner_id, name="Наличные")
            # Метки стираются в прошлое: станет видно, какую из них меняет переименование.
            await session.execute(
                update(Account)
                .where(Account.id == account_id)
                .values(created_at=LONG_AGO, updated_at=LONG_AGO)
            )
            await session.commit()

        before = datetime.now(UTC)
        async with app_session(app) as writer:
            renamed = await rename_owned_account(
                writer, account_id=account_id, user_id=owner_id, name="Карта"
            )
            await writer.commit()
        after = datetime.now(UTC)

        async with app_session(app) as reader:
            name, created_at, updated_at = await stored_account(reader, account_id)

    assert renamed == (owner_id, LONG_AGO)
    assert name == "Карта"
    assert created_at == LONG_AGO
    assert updated_at.tzinfo is not None
    assert updated_at.utcoffset() == UTC_OFFSET
    assert before <= updated_at <= after


async def test_delete_removes_only_own_account_and_only_once(app: FastAPI) -> None:
    """Удаление: 1 — свой счёт; 0 — чужой, несуществующий и уже удалённый."""
    async with running(app), app_session(app) as session:
        owner_id = await add_user(session)
        other_id = await add_user(session, "Пётр Иванов")
        own_id = await add_account(session, owner_id=owner_id, name="Наличные")
        foreign_id = await add_account(session, owner_id=other_id, name="Чужой")

        async with app_session(app) as writer:
            foreign = await delete_owned_account(writer, account_id=foreign_id, user_id=owner_id)
            missing = await delete_owned_account(writer, account_id=uuid.uuid4(), user_id=owner_id)
            own = await delete_owned_account(writer, account_id=own_id, user_id=owner_id)
            await writer.commit()
            repeated = await delete_owned_account(writer, account_id=own_id, user_id=owner_id)

        async with app_session(app) as reader:
            remaining = await existing_accounts(reader, own_id, foreign_id)

    assert (foreign, missing, own, repeated) == (0, 0, 1, 0)
    assert remaining == {foreign_id}


async def test_write_operators_keep_to_ownership_however_wide_visibility_gets(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Операторы записи фильтруются владением, а не видимостью. Сейчас условия совпадают,
    и замена одного другим в операторе была бы незаметна; поэтому здесь видимость
    искусственно расширена до «всё видно» (`visible_to` → `true()`) — так, как это сделает
    `account-sharing-be`. Чужой счёт попадает в список, но переименование возвращает
    `None`, удаление — 0, и счёт не меняется (маршрут отвечает на это 404)."""
    monkeypatch.setattr(account_model, "visible_to", lambda user_id: true())
    async with running(app), app_session(app) as session:
        owner_id = await add_user(session)
        other_id = await add_user(session, "Пётр Иванов")
        own_id = await add_account(session, owner_id=owner_id, name="Наличные")
        foreign_id = await add_account(session, owner_id=other_id, name="Чужой")

        async with app_session(app) as reader:
            # Видимость действительно расширена: чужой счёт виден пользователю.
            visible = await list_visible_accounts(reader, user_id=owner_id)

        async with app_session(app) as writer:
            renamed = await rename_owned_account(
                writer, account_id=foreign_id, user_id=owner_id, name="Чужое имя"
            )
            deleted = await delete_owned_account(writer, account_id=foreign_id, user_id=owner_id)
            await writer.commit()

        async with app_session(app) as reader:
            name, _, _ = await stored_account(reader, foreign_id)
            remaining = await existing_accounts(reader, own_id, foreign_id)

    # База у тестов общая: при «всё видно» в списке и счета других тестов.
    assert {own_id, foreign_id} <= {account.id for account in visible}
    assert renamed is None
    assert deleted == 0
    assert name == "Чужой"
    assert remaining == {own_id, foreign_id}


async def test_write_functions_do_not_commit(app: FastAPI) -> None:
    """Фиксирует маршрут: сессия, закрытая без `commit()`, не оставляет в базе ни
    переименования, ни удаления."""
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            account_id = await add_account(session, owner_id=owner_id, name="Наличные")

        async with app_session(app) as writer:
            await rename_owned_account(
                writer, account_id=account_id, user_id=owner_id, name="Карта"
            )
        async with app_session(app) as reader:
            assert (await stored_account(reader, account_id))[0] == "Наличные"

        async with app_session(app) as writer:
            await delete_owned_account(writer, account_id=account_id, user_id=owner_id)
        async with app_session(app) as reader:
            assert await existing_accounts(reader, account_id) == {account_id}


async def test_timestamps_of_created_account_are_aware_utc(app: FastAPI) -> None:
    """Метки созданного счёта — осознанные, с нулевым смещением (UTC), и равны моменту записи:
    SQLite хранит дату без зоны, а `UTCDateTime` возвращает её при чтении."""
    before = datetime.now(UTC)

    async with running(app), app_session(app) as session:
        owner_id = await add_user(session)
        account = Account(name="Наличные", owner_id=owner_id)
        session.add(account)
        await session.commit()
        after = datetime.now(UTC)

    assert isinstance(account.id, uuid.UUID)
    for attribute in ("created_at", "updated_at"):
        moment: datetime = getattr(account, attribute)
        assert moment.tzinfo is not None, attribute
        assert moment.utcoffset() == UTC_OFFSET, attribute
        assert before <= moment <= after, attribute


async def test_deleting_user_deletes_their_accounts(app: FastAPI) -> None:
    """Сценарий «Пользователь удалён»: счета удаляются вместе с владельцем (`ON DELETE
    CASCADE`; внешние ключи включены на каждом соединении движка приложения), счета
    других пользователей остаются."""
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            other_id = await add_user(session, "Пётр Иванов")
            own_ids = [
                await add_account(session, owner_id=owner_id, name=f"Счёт {index}")
                for index in range(2)
            ]
            kept_id = await add_account(session, owner_id=other_id, name="Чужой")

            await session.execute(delete(User).where(User.id == owner_id))
            await session.commit()

        async with app_session(app) as reader:
            remaining = await existing_accounts(reader, *own_ids, kept_id)

    assert remaining == {kept_id}


async def test_account_without_owner_is_rejected_by_the_database(app: FastAPI) -> None:
    """Сценарий «Счёт без владельца»: ссылка на несуществующего пользователя отвергается
    базой на движке приложения."""
    async with running(app), app_session(app) as session:
        owner_id = await add_user(session)
        account_id = await add_account(session, owner_id=owner_id, name="Наличные")
        orphan = Account(name="Сирота", owner_id=uuid.uuid4())
        session.add(orphan)
        with pytest.raises(IntegrityError, match="FOREIGN KEY constraint failed"):
            await session.commit()

        async with app_session(app) as reader:
            # Счёт-сирота не появился; соединение продолжает работать после отказа.
            assert await existing_accounts(reader, orphan.id) == set()
            assert await existing_accounts(reader, account_id) == {account_id}


def test_role_of_owner_and_member() -> None:
    """Роль вычисляется, а не хранится: владелец — `owner`, любой другой пользователь — `member`."""
    owner_id, other_id = uuid.uuid4(), uuid.uuid4()

    assert role_of(owner_id, owner_id) == "owner"
    assert role_of(owner_id, other_id) == "member"
