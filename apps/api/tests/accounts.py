"""Помощники тестов счетов: пути маршрутов, тело 404 и подготовка счетов прямо в базе."""

import uuid
from datetime import datetime

from fastapi import FastAPI

from app.models.account import Account
from tests.helpers import app_session

ACCOUNTS_PATH = "/api/accounts"
# Тело 404 — как у несуществующего маршрута: одинаково для чужого и несуществующего счёта.
NOT_FOUND_BODY = {"detail": "Not Found"}


def account_path(account_id: uuid.UUID | str) -> str:
    """Адрес одного счёта: `/api/accounts/{account_id}`."""
    return f"{ACCOUNTS_PATH}/{account_id}"


async def make_account(
    app: FastAPI,
    *,
    owner_id: uuid.UUID,
    name: str = "Счёт",
    created_at: datetime | None = None,
) -> uuid.UUID:
    """Создаёт счёт прямо в базе (без HTTP — быстрее для подготовительных данных) и
    возвращает его `id`. `created_at` задаёт время создания — для проверки порядка списка.

    Приложение должно быть запущено (фикстура `client` или `running(app)`): сессия берётся
    из фабрики, созданной при старте.
    """
    account = Account(name=name, owner_id=owner_id)
    if created_at is not None:
        account.created_at = created_at
    async with app_session(app) as session:
        session.add(account)
        await session.commit()
    return account.id
