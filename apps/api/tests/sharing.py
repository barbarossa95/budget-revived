"""Помощники тестов совместного доступа: пути маршрутов, тела ошибок и подготовка
участников и приглашений прямо в базе."""

import uuid
from datetime import datetime, timedelta

from fastapi import FastAPI

from app.models.account import AccountShare
from app.models.account_invite import AccountInvite, generate_invite_token, hash_invite_token
from app.models.base import utc_now
from tests.accounts import ACCOUNTS_PATH
from tests.helpers import app_session

JOIN_PATH = "/api/invites/join"
# Тело 403 — как у стандартного ответа FastAPI: одинаково для любого маршрута управления.
FORBIDDEN_BODY = {"detail": "Forbidden"}


def invites_path(account_id: uuid.UUID | str) -> str:
    """Адрес приглашений счёта: `/api/accounts/{account_id}/invites`."""
    return f"{ACCOUNTS_PATH}/{account_id}/invites"


def invite_path(account_id: uuid.UUID | str, invite_id: uuid.UUID | str) -> str:
    """Адрес одного приглашения: `/api/accounts/{account_id}/invites/{invite_id}`."""
    return f"{invites_path(account_id)}/{invite_id}"


def members_path(account_id: uuid.UUID | str) -> str:
    """Адрес участников счёта: `/api/accounts/{account_id}/members`."""
    return f"{ACCOUNTS_PATH}/{account_id}/members"


def member_path(account_id: uuid.UUID | str, user_id: uuid.UUID | str) -> str:
    """Адрес одного участника: `/api/accounts/{account_id}/members/{user_id}`."""
    return f"{members_path(account_id)}/{user_id}"


async def make_member(
    app: FastAPI,
    *,
    account_id: uuid.UUID,
    user_id: uuid.UUID,
    created_at: datetime | None = None,
) -> None:
    """Делает пользователя участником счёта прямо в базе; `created_at` задаёт время
    присоединения (для проверки порядка списка участников)."""
    async with app_session(app) as session:
        session.add(
            AccountShare(
                account_id=account_id,
                user_id=user_id,
                created_at=created_at if created_at is not None else utc_now(),
            )
        )
        await session.commit()


async def make_invite(
    app: FastAPI,
    *,
    account_id: uuid.UUID,
    created_by: uuid.UUID,
    token: str | None = None,
    created_at: datetime | None = None,
    expires_at: datetime | None = None,
    revoked_at: datetime | None = None,
) -> tuple[uuid.UUID, str]:
    """Создаёт приглашение прямо в базе (без HTTP — быстрее для подготовительных данных)
    и возвращает `(id, токен)`; в базе хранится хеш токена — функцией приложения.

    `token` по умолчанию генерируется (хеш уникален во всей базе, а база у тестов общая),
    `expires_at` — неделя с момента создания; `revoked_at` задаёт уже отозванное
    приглашение, `expires_at` в прошлом — истёкшее.
    """
    value = token if token is not None else generate_invite_token()
    created = created_at if created_at is not None else utc_now()
    invite = AccountInvite(
        account_id=account_id,
        created_by=created_by,
        token_hash=hash_invite_token(value),
        created_at=created,
        expires_at=expires_at if expires_at is not None else created + timedelta(days=7),
        revoked_at=revoked_at,
    )
    async with app_session(app) as session:
        session.add(invite)
        await session.commit()
    return invite.id, value
