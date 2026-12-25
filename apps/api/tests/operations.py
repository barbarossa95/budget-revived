"""Помощники тестов операций: пути маршрутов и подготовка операций прямо в базе.

Тело 404 (`NOT_FOUND_BODY`) — то же, что у счетов, и импортируется тестами операций из
`tests/accounts.py`: операции доступны владельцу и участникам счёта, а постороннему счёт
отвечает «Not Found», как несуществующий."""

import datetime
import uuid

from fastapi import FastAPI

from app.models.operation import Operation, OperationGroup, OperationType
from tests.accounts import ACCOUNTS_PATH
from tests.helpers import app_session

OPERATIONS_PATH = "/api/operations"


def operations_path(account_id: uuid.UUID | str) -> str:
    """Адрес операций счёта: `/api/accounts/{account_id}/operations`."""
    return f"{ACCOUNTS_PATH}/{account_id}/operations"


def operation_path(operation_id: uuid.UUID | str) -> str:
    """Адрес одной операции: `/api/operations/{operation_id}`."""
    return f"{OPERATIONS_PATH}/{operation_id}"


def transition_path(operation_id: uuid.UUID | str) -> str:
    """Адрес перехода операции между группами: `/api/operations/{operation_id}/transition`."""
    return f"{operation_path(operation_id)}/transition"


def balances_path(account_id: uuid.UUID | str) -> str:
    """Адрес балансов счёта: `/api/accounts/{account_id}/balances`."""
    return f"{ACCOUNTS_PATH}/{account_id}/balances"


async def make_operation(
    app: FastAPI,
    *,
    account_id: uuid.UUID,
    op_group: OperationGroup,
    type: OperationType = "expense",
    amount_minor: int = 100,
    date: datetime.date | None = datetime.date(2026, 12, 20),
    description: str | None = None,
    created_by: uuid.UUID | None = None,
    created_at: datetime.datetime | None = None,
) -> uuid.UUID:
    """Создаёт операцию прямо в базе (без HTTP — быстрее для подготовительных данных) и
    возвращает её `id`. `date=None` — операция без даты (только для кандидата);
    `created_at` задаёт время создания — для проверки порядка списка и меток.

    Приложение должно быть запущено (фикстура `client` или `running(app)`): сессия берётся
    из фабрики, созданной при старте.
    """
    operation = Operation(
        account_id=account_id,
        amount_minor=amount_minor,
        type=type,
        description=description,
        date=date,
        op_group=op_group,
        created_by=created_by,
    )
    if created_at is not None:
        operation.created_at = created_at
    async with app_session(app) as session:
        session.add(operation)
        await session.commit()
    return operation.id
