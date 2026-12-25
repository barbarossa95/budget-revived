"""Тесты доступа к данным операций без HTTP: функции суммы, порядок списка и фильтр по
группе, чтение и запись только в счетах, видимых пользователю (владельцу и участнику),
ограничения таблицы и каскады при удалении счёта и автора операции."""

import uuid
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.operation import (
    MAX_AMOUNT_MINOR,
    Operation,
    account_balances,
    amount_minor,
    delete_visible_operation,
    find_visible_operation,
    format_amount,
    list_operations,
    transition_operation,
    update_visible_operation,
)
from app.models.user import User
from tests.accounts import make_account
from tests.helpers import app_session, running
from tests.operations import make_operation
from tests.sharing import make_member
from tests.telegram import make_user

# Дата «сегодня» для перехода кандидата без даты: задаётся параметром, часы не подменяются.
TODAY = date(2026, 12, 20)


async def existing_operations(session: AsyncSession, *operation_ids: uuid.UUID) -> set[uuid.UUID]:
    """Те из заданных операций, что остались в базе (база у тестов общая)."""
    statement = select(Operation.id).where(Operation.id.in_(operation_ids))
    return set((await session.execute(statement)).scalars().all())


async def account_operation_count(session: AsyncSession, account_id: uuid.UUID) -> int:
    statement = select(Operation.id).where(Operation.account_id == account_id)
    return len((await session.execute(statement)).scalars().all())


def test_amount_helpers_round_trip_exactly() -> None:
    """`amount_minor` ↔ `format_amount` без потерь на границах (минимум, максимум) и для
    отрицательных сумм баланса: знак, целая часть, точка и ровно две цифры дробной части."""
    for amount in ("0.01", "1234.56", "99999999.99"):
        assert format_amount(amount_minor(amount)) == amount
    assert amount_minor("99999999.99") == MAX_AMOUNT_MINOR
    assert format_amount(-12345) == "-123.45"
    assert format_amount(-5) == "-0.05"
    assert format_amount(0) == "0.00"


async def test_operations_are_listed_by_date_then_creation_time_with_filter(
    app: FastAPI,
) -> None:
    """Порядок списка: по убыванию даты, при равной дате — по убыванию времени создания,
    операции без даты — в конце; фильтр по группе оставляет только операции этой группы."""
    base = datetime(2026, 12, 1, tzinfo=UTC)
    async with running(app):
        user_id = await make_user(app)
        account_id = await make_account(app, owner_id=user_id, name="Наличные")
        created = {
            "18": await make_operation(
                app,
                account_id=account_id,
                op_group="purchased",
                date=date(2026, 12, 18),
                created_at=base,
            ),
            "22 раньше": await make_operation(
                app,
                account_id=account_id,
                op_group="purchased",
                type="income",
                date=date(2026, 12, 22),
                created_at=base + timedelta(hours=1),
            ),
            "25": await make_operation(
                app,
                account_id=account_id,
                op_group="planned",
                date=date(2026, 12, 25),
                created_at=base,
            ),
            "без даты раньше": await make_operation(
                app, account_id=account_id, op_group="candidate", date=None, created_at=base
            ),
            "22 позже": await make_operation(
                app,
                account_id=account_id,
                op_group="purchased",
                date=date(2026, 12, 22),
                created_at=base + timedelta(hours=4),
            ),
            "19": await make_operation(
                app,
                account_id=account_id,
                op_group="candidate",
                date=date(2026, 12, 19),
                created_at=base,
            ),
            "без даты позже": await make_operation(
                app,
                account_id=account_id,
                op_group="candidate",
                date=None,
                created_at=base + timedelta(minutes=2),
            ),
        }

        async with app_session(app) as reader:
            operations = await list_operations(reader, account_id=account_id, user_id=user_id)
            candidates = await list_operations(
                reader, account_id=account_id, user_id=user_id, group="candidate"
            )
            purchased = await list_operations(
                reader, account_id=account_id, user_id=user_id, group="purchased"
            )

    def ids(items: Sequence[Operation]) -> list[uuid.UUID]:
        return [item.id for item in items]

    assert ids(operations) == [
        created[name]
        for name in ("25", "22 позже", "22 раньше", "19", "18", "без даты позже", "без даты раньше")
    ]
    assert ids(candidates) == [created["19"], created["без даты позже"], created["без даты раньше"]]
    assert ids(purchased) == [created["22 позже"], created["22 раньше"], created["18"]]


async def test_writes_apply_only_to_operations_of_visible_accounts(app: FastAPI) -> None:
    """Балансы считаются по купленным и запланированным (кандидаты не считаются), пустой
    счёт — нули. Постороннему список пуст, балансы нулевые, поиск, изменение и удаление не
    находят операцию; участник меняет и переводит операцию; повторный переход с устаревшей
    ожидаемой группой не находит строк, хотя операция по-прежнему видна."""
    an_hour_ago = datetime.now(UTC) - timedelta(hours=1)
    async with running(app):
        owner_id = await make_user(app)
        member_id = await make_user(app)
        outsider_id = await make_user(app)
        account_id = await make_account(app, owner_id=owner_id, name="Семейный")
        empty_id = await make_account(app, owner_id=owner_id, name="Пустой")
        target_account_id = await make_account(app, owner_id=owner_id, name="Цель правки")
        await make_member(app, account_id=account_id, user_id=member_id)
        await make_member(app, account_id=target_account_id, user_id=member_id)
        # Куплено: расход 8000 и доход 5000 → −3000; запланирован доход 2000 → −1000;
        # кандидат-расход 99999 в итоги не входит.
        rows: list[dict[str, Any]] = [
            {"op_group": "purchased", "amount_minor": 8000},
            {"op_group": "purchased", "type": "income", "amount_minor": 5000},
            {
                "op_group": "planned",
                "type": "income",
                "amount_minor": 2000,
                "date": date(2026, 12, 25),
            },
            {"op_group": "candidate", "amount_minor": 99999, "date": None},
        ]
        for row in rows:
            await make_operation(app, account_id=account_id, **row)
        # Цели записи — в отдельном счёте, чтобы не менять итоги «смешанного».
        target_id = await make_operation(
            app, account_id=target_account_id, op_group="purchased", created_at=an_hour_ago
        )
        candidate_id = await make_operation(
            app, account_id=target_account_id, op_group="candidate", date=None
        )

        async with app_session(app) as reader:
            empty = await account_balances(reader, account_id=empty_id, user_id=owner_id)
            mixed = await account_balances(reader, account_id=account_id, user_id=owner_id)

        async with app_session(app) as outsider:
            listed = await list_operations(outsider, account_id=account_id, user_id=outsider_id)
            balances = await account_balances(outsider, account_id=account_id, user_id=outsider_id)
            found = await find_visible_operation(
                outsider, operation_id=target_id, user_id=outsider_id
            )
            updated = await update_visible_operation(
                outsider,
                operation_id=target_id,
                user_id=outsider_id,
                values={"description": "Чужая правка"},
                now=datetime.now(UTC),
            )
            deleted = await delete_visible_operation(
                outsider, operation_id=target_id, user_id=outsider_id
            )
            await outsider.commit()

        now = datetime.now(UTC)
        async with app_session(app) as member:
            changed = await update_visible_operation(
                member,
                operation_id=target_id,
                user_id=member_id,
                values={"description": "Правка участника"},
                now=now,
            )
            await member.commit()
            moved = await transition_operation(
                member,
                operation_id=candidate_id,
                user_id=member_id,
                expected_group="candidate",
                to="planned",
                today=TODAY,
                now=now,
            )
            await member.commit()
            repeated = await transition_operation(
                member,
                operation_id=candidate_id,
                user_id=member_id,
                expected_group="candidate",
                to="planned",
                today=TODAY,
                now=now,
            )
        async with app_session(app) as reader:
            still_visible = await find_visible_operation(
                reader, operation_id=candidate_id, user_id=member_id
            )

    assert empty == (0, 0)
    assert mixed == (-3000, -1000)
    assert listed == []
    assert balances == (0, 0)
    assert found is None
    assert updated is None
    assert deleted == 0
    assert changed is not None
    assert (changed.description, changed.created_at, changed.updated_at) == (
        "Правка участника",
        an_hour_ago,
        now,
    )
    assert moved is not None
    assert (moved.op_group, moved.date, moved.updated_at) == ("planned", TODAY, now)
    assert repeated is None
    assert still_visible is not None


async def test_database_rejects_impossible_operations_and_cascades_on_account_delete(
    app: FastAPI,
) -> None:
    """На движке приложения (внешние ключи включены) база отвергает нулевую сумму,
    неизвестную группу и тип, купленную операцию без даты и операцию без счёта. Один
    `DELETE` счёта снимает операции только этого счёта; удаление строки автора оставляет
    его операции в чужом счёте с пустым `created_by`."""
    async with running(app):
        author_id = await make_user(app)
        other_id = await make_user(app)
        account_id = await make_account(app, owner_id=author_id, name="Наличные")
        other_account_id = await make_account(app, owner_id=other_id, name="Карта")
        removed_id = await make_operation(
            app, account_id=account_id, op_group="purchased", created_by=author_id
        )
        kept_id = await make_operation(
            app, account_id=other_account_id, op_group="purchased", created_by=author_id
        )

        valid: dict[str, Any] = {
            "account_id": account_id,
            "amount_minor": 100,
            "type": "expense",
            "op_group": "purchased",
            "date": date(2026, 12, 20),
        }
        impossible: list[tuple[dict[str, Any], str]] = [
            ({"amount_minor": 0}, "ck_operations_amount"),
            ({"op_group": "done"}, "ck_operations_op_group"),
            ({"type": "x"}, "ck_operations_type"),
            ({"date": None}, "ck_operations_date"),
            ({"account_id": uuid.uuid4()}, "FOREIGN KEY constraint failed"),
        ]
        # Каждый случай — в своей сессии: после ошибки базы сессия ожидает отката, а
        # экземпляры откатившихся строк читать нельзя.
        for changes, constraint in impossible:
            async with app_session(app) as session:
                session.add(Operation(**{**valid, **changes}))
                with pytest.raises(IntegrityError, match=constraint):
                    await session.commit()

        async with app_session(app) as reader:
            assert await account_operation_count(reader, account_id) == 1

        async with app_session(app) as session:
            await session.execute(delete(Account).where(Account.id == account_id))
            await session.commit()
        async with app_session(app) as reader:
            remaining = await existing_operations(reader, removed_id, kept_id)

        assert remaining == {kept_id}

        async with app_session(app) as session:
            await session.execute(delete(User).where(User.id == author_id))
            await session.commit()
        async with app_session(app) as reader:
            remaining = await existing_operations(reader, kept_id)
            created_by = (
                await reader.execute(select(Operation.created_by).where(Operation.id == kept_id))
            ).scalar_one()

    assert remaining == {kept_id}
    assert created_by is None
