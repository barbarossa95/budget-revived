"""Тесты приглашений и доступа к счёту без HTTP: токен (генерация и хеш), условие
активности приглашения (поиск по токену, список, подсчёт), отзыв, метки создания,
целостность (уникальность хеша, внешние ключи) и каскадное удаление вместе со счётом
и пользователем."""

import hashlib
import re
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from sqlalchemy import Select, delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account, AccountShare
from app.models.account_invite import (
    AccountInvite,
    count_active_invites,
    create_account_invite,
    find_active_invite,
    generate_invite_token,
    hash_invite_token,
    list_active_invites,
    revoke_account_invite,
    revoke_active_invites,
)
from app.models.user import User, upsert_user
from tests.helpers import UTC_OFFSET, app_session, running
from tests.telegram import unique_telegram_id

NOW = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)
A_DAY = timedelta(days=1)


async def add_user(session: AsyncSession, name: str = "Иван Петров") -> uuid.UUID:
    """Создаёт пользователя прямо в базе (со своим уникальным `telegram_id`) и фиксирует."""
    user_id = await upsert_user(session, telegram_id=unique_telegram_id(), name=name)
    await session.commit()
    return user_id


async def add_account(session: AsyncSession, *, owner_id: uuid.UUID, name: str) -> uuid.UUID:
    """Создаёт счёт напрямую в базе и фиксирует; возвращает его `id`."""
    account = Account(name=name, owner_id=owner_id)
    session.add(account)
    await session.commit()
    return account.id


def invite_row(
    *,
    account_id: uuid.UUID,
    created_by: uuid.UUID,
    value: str,
    created_at: datetime,
    expires_at: datetime,
    revoked_at: datetime | None = None,
    invite_id: uuid.UUID | None = None,
) -> AccountInvite:
    """Строка приглашения напрямую в базе: `value` — открытый токен, хеш — функцией
    приложения."""
    return AccountInvite(
        id=invite_id if invite_id is not None else uuid.uuid4(),
        account_id=account_id,
        created_by=created_by,
        token_hash=hash_invite_token(value),
        created_at=created_at,
        expires_at=expires_at,
        revoked_at=revoked_at,
    )


async def scalar_values[Value](session: AsyncSession, statement: Select[Value]) -> list[Value]:
    """Все значения первого столбца скалярного `SELECT` в порядке базы."""
    return list((await session.execute(statement)).scalars().all())


def invite_account_ids(account_id: uuid.UUID) -> Select[uuid.UUID]:
    """Скалярный `SELECT`: `account_id` приглашений счёта (по одному на приглашение)."""
    return select(AccountInvite.account_id).where(AccountInvite.account_id == account_id)


def share_account_ids(account_id: uuid.UUID) -> Select[uuid.UUID]:
    """Скалярный `SELECT`: `account_id` записей доступа счёта."""
    return select(AccountShare.account_id).where(AccountShare.account_id == account_id)


def share_user_ids(user_id: uuid.UUID) -> Select[uuid.UUID]:
    """Скалярный `SELECT`: `user_id` записей доступа пользователя."""
    return select(AccountShare.user_id).where(AccountShare.user_id == user_id)


def stored_token_hashes(account_id: uuid.UUID) -> Select[str]:
    """Скалярный `SELECT`: хеши токенов приглашений счёта."""
    return select(AccountInvite.token_hash).where(AccountInvite.account_id == account_id)


def test_token_is_urlsafe_and_hashed_with_sha256() -> None:
    """Токен — 43 символа алфавита `A–Z a–z 0–9 - _` (вставляется в путь `/join/<token>` и в
    `startapp` без кодирования), токены различны; хранится SHA-256 от токена — 64
    шестнадцатеричные цифры, не равные самому токену."""
    alphabet = re.compile(r"[A-Za-z0-9_-]{43}")

    tokens = [generate_invite_token() for _ in range(100)]
    (token,) = tokens[:1]
    digest = hash_invite_token(token)

    assert all(alphabet.fullmatch(token) for token in tokens)
    assert len(set(tokens)) == len(tokens)
    assert re.fullmatch(r"[0-9a-f]{64}", digest)
    assert digest == hashlib.sha256(token.encode("utf-8")).hexdigest()
    assert digest != token


async def test_only_active_invites_of_the_account_are_found_listed_and_counted(
    app: FastAPI,
) -> None:
    """Активно приглашение, пока оно не отозвано и срок не истёк, — одно условие для поиска
    по токену, списка и подсчёта: неизвестный, отозванный и истёкший токен не находятся,
    в список и подсчёт входят только активные приглашения своего счёта, список — в
    порядке создания."""
    # Хеш токена уникален во всей базе, а база у тестов общая — значения всегда свежие.
    older, newer, revoked, expired, other_account = (generate_invite_token() for _ in range(5))
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            account_id = await add_account(session, owner_id=owner_id, name="Семейный")
            other_id = await add_account(session, owner_id=owner_id, name="Личный")
            first, second = uuid.uuid4(), uuid.uuid4()
            session.add_all(
                [
                    invite_row(
                        invite_id=first,
                        account_id=account_id,
                        created_by=owner_id,
                        value=older,
                        created_at=NOW - timedelta(hours=3),
                        expires_at=NOW + A_DAY,
                    ),
                    invite_row(
                        invite_id=second,
                        account_id=account_id,
                        created_by=owner_id,
                        value=newer,
                        created_at=NOW - timedelta(hours=2),
                        expires_at=NOW + 2 * A_DAY,
                    ),
                    invite_row(
                        account_id=account_id,
                        created_by=owner_id,
                        value=revoked,
                        created_at=NOW - timedelta(hours=4),
                        expires_at=NOW + 3 * A_DAY,
                        revoked_at=NOW - timedelta(hours=1),
                    ),
                    invite_row(
                        account_id=account_id,
                        created_by=owner_id,
                        value=expired,
                        created_at=NOW - timedelta(hours=5),
                        expires_at=NOW - timedelta(minutes=1),
                    ),
                    invite_row(
                        account_id=other_id,
                        created_by=owner_id,
                        value=other_account,
                        created_at=NOW - timedelta(hours=6),
                        expires_at=NOW + A_DAY,
                    ),
                ]
            )
            await session.commit()

        async with app_session(app) as reader:
            found = [
                await find_active_invite(reader, token_hash=hash_invite_token(value), now=NOW)
                for value in (older, generate_invite_token(), revoked, expired)
            ]
            listed = await list_active_invites(reader, account_id=account_id, now=NOW)
            counted = await count_active_invites(reader, account_id=account_id, now=NOW)
            other_counted = await count_active_invites(reader, account_id=other_id, now=NOW)

    # По токену находится только активное приглашение; в списке — активные своего счёта
    # в порядке создания.
    assert [invite.id if invite is not None else None for invite in found] == [
        first,
        None,
        None,
        None,
    ]
    assert [invite.id for invite in listed] == [first, second]
    assert (counted, other_counted) == (2, 1)


async def test_revocation_touches_only_active_invites_of_the_account(app: FastAPI) -> None:
    """Отзыв одного приглашения: 1 — активное своего счёта, 0 — отозванное, истёкшее и
    приглашение другого счёта; отзыв всех активных приглашений счёта возвращает число
    отозванных, не трогает неактивные и чужие счета; `revoked_at` — осознанная метка UTC,
    равная переданному моменту."""
    revoked_at = NOW + timedelta(hours=1)
    first_value, second_value, revoked_value, expired_value, other_value = (
        generate_invite_token() for _ in range(5)
    )
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            account_id = await add_account(session, owner_id=owner_id, name="Семейный")
            other_id = await add_account(session, owner_id=owner_id, name="Личный")
            first, second, already_revoked, expired_invite, other = [uuid.uuid4() for _ in range(5)]
            session.add_all(
                [
                    invite_row(
                        invite_id=first,
                        account_id=account_id,
                        created_by=owner_id,
                        value=first_value,
                        created_at=NOW - timedelta(hours=4),
                        expires_at=NOW + A_DAY,
                    ),
                    invite_row(
                        invite_id=second,
                        account_id=account_id,
                        created_by=owner_id,
                        value=second_value,
                        created_at=NOW - timedelta(hours=3),
                        expires_at=NOW + A_DAY,
                    ),
                    invite_row(
                        invite_id=already_revoked,
                        account_id=account_id,
                        created_by=owner_id,
                        value=revoked_value,
                        created_at=NOW - timedelta(hours=2),
                        expires_at=NOW + A_DAY,
                        revoked_at=NOW - timedelta(hours=1),
                    ),
                    invite_row(
                        invite_id=expired_invite,
                        account_id=account_id,
                        created_by=owner_id,
                        value=expired_value,
                        created_at=NOW - timedelta(hours=2),
                        expires_at=NOW - timedelta(minutes=1),
                    ),
                    invite_row(
                        invite_id=other,
                        account_id=other_id,
                        created_by=owner_id,
                        value=other_value,
                        created_at=NOW - timedelta(hours=1),
                        expires_at=NOW + A_DAY,
                    ),
                ]
            )
            await session.commit()

        async with app_session(app) as writer:
            single = [
                await revoke_account_invite(
                    writer, account_id=account_id, invite_id=first, now=revoked_at
                ),
                await revoke_account_invite(
                    writer, account_id=account_id, invite_id=first, now=revoked_at
                ),
                await revoke_account_invite(
                    writer, account_id=account_id, invite_id=already_revoked, now=revoked_at
                ),
                await revoke_account_invite(
                    writer, account_id=account_id, invite_id=expired_invite, now=revoked_at
                ),
                await revoke_account_invite(
                    writer, account_id=account_id, invite_id=other, now=revoked_at
                ),
            ]
            await writer.commit()
        async with app_session(app) as reader:
            revoked_invite = await reader.get(AccountInvite, first)
            assert revoked_invite is not None
            stored_revoked_at = revoked_invite.revoked_at

        async with app_session(app) as writer:
            all_active = await revoke_active_invites(writer, account_id=account_id, now=revoked_at)
            await writer.commit()
            nothing_left = await revoke_active_invites(
                writer, account_id=account_id, now=revoked_at
            )
            await writer.commit()
        async with app_session(app) as reader:
            untouched = await reader.get(AccountInvite, other)
            assert untouched is not None
            other_revoked_at = untouched.revoked_at

    assert single == [1, 0, 0, 0, 0]
    assert stored_revoked_at == revoked_at
    assert stored_revoked_at is not None and stored_revoked_at.utcoffset() == UTC_OFFSET
    assert (all_active, nothing_left) == (1, 0)
    assert other_revoked_at is None


async def test_created_invite_takes_both_timestamps_from_now(app: FastAPI) -> None:
    """`create_account_invite` задаёт обе метки от переданного `now` (`created_at == now`,
    `expires_at == now + срок`), хранит хеш токена и ничего не фиксирует: сессия,
    закрытая без `commit()`, не оставляет строки; метки созданной строки — осознанные UTC."""
    value = generate_invite_token()
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            account_id = await add_account(session, owner_id=owner_id, name="Семейный")

        async with app_session(app) as writer:
            create_account_invite(
                writer,
                account_id=account_id,
                created_by=owner_id,
                token=value,
                now=NOW,
                expires_seconds=3600,
            )
        async with app_session(app) as reader:
            uncommitted = await count_active_invites(reader, account_id=account_id, now=NOW)

        async with app_session(app) as writer:
            invite = create_account_invite(
                writer,
                account_id=account_id,
                created_by=owner_id,
                token=value,
                now=NOW,
                expires_seconds=3600,
            )
            await writer.commit()
            invite_id = invite.id
        async with app_session(app) as reader:
            stored = await reader.get(AccountInvite, invite_id)

    assert uncommitted == 0
    assert stored is not None
    assert stored.created_at == NOW
    assert stored.expires_at == NOW + timedelta(seconds=3600)
    assert stored.created_at.utcoffset() == UTC_OFFSET
    assert stored.token_hash == hash_invite_token(value)


async def test_database_rejects_duplicate_hash_and_orphans(app: FastAPI) -> None:
    """Сценарий «Доступ без счёта»: повторный `token_hash` отвергается уникальным
    ограничением, приглашение или запись доступа без счёта и без пользователя — внешним
    ключом; строка не появляется, соединение продолжает работать."""
    duplicate, no_account, no_user = (generate_invite_token() for _ in range(3))
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            account_id = await add_account(session, owner_id=owner_id, name="Семейный")
            session.add(
                invite_row(
                    account_id=account_id,
                    created_by=owner_id,
                    value=duplicate,
                    created_at=NOW,
                    expires_at=NOW + A_DAY,
                )
            )
            await session.commit()

            session.add(
                invite_row(
                    account_id=account_id,
                    created_by=owner_id,
                    value=duplicate,
                    created_at=NOW,
                    expires_at=NOW + A_DAY,
                )
            )
            with pytest.raises(IntegrityError, match="UNIQUE constraint failed"):
                await session.commit()
            await session.rollback()

            missing = uuid.uuid4()
            orphans = [
                invite_row(
                    account_id=missing,
                    created_by=owner_id,
                    value=no_account,
                    created_at=NOW,
                    expires_at=NOW + A_DAY,
                ),
                invite_row(
                    account_id=account_id,
                    created_by=missing,
                    value=no_user,
                    created_at=NOW,
                    expires_at=NOW + A_DAY,
                ),
                AccountShare(account_id=missing, user_id=owner_id, created_at=NOW),
                AccountShare(account_id=account_id, user_id=missing, created_at=NOW),
            ]
            for orphan in orphans:
                session.add(orphan)
                with pytest.raises(IntegrityError, match="FOREIGN KEY constraint failed"):
                    await session.commit()
                await session.rollback()

        async with app_session(app) as reader:
            remaining = await scalar_values(reader, stored_token_hashes(account_id))

    assert remaining == [hash_invite_token(duplicate)]


async def test_deleting_account_or_user_cascades_to_invites_and_shares(app: FastAPI) -> None:
    """Сценарии «Счёт удалён» и «Пользователь удалён» на движке приложения: один `DELETE`
    счёта снимает приглашения и доступы только этого счёта; удаление пользователя-участника
    — его записи доступа; удаление владельца — его счета с приглашениями и доступами."""
    async with running(app):
        async with app_session(app) as session:
            owner_id = await add_user(session)
            member_id = await add_user(session, "Пётр Иванов")
            removed_id = await add_account(session, owner_id=owner_id, name="Удаляемый")
            kept_id = await add_account(session, owner_id=owner_id, name="Оставляемый")
            for account_id in (removed_id, kept_id):
                session.add_all(
                    [
                        invite_row(
                            account_id=account_id,
                            created_by=owner_id,
                            value=generate_invite_token(),
                            created_at=NOW,
                            expires_at=NOW + A_DAY,
                        ),
                        AccountShare(account_id=account_id, user_id=member_id, created_at=NOW),
                    ]
                )
            await session.commit()

            # Один `DELETE` счёта: приглашения и доступы снимает база — только его.
            await session.execute(delete(Account).where(Account.id == removed_id))
            await session.commit()
        async with app_session(app) as reader:
            removed_invites = await scalar_values(reader, invite_account_ids(removed_id))
            removed_shares = await scalar_values(reader, share_account_ids(removed_id))
            kept_shares = await scalar_values(reader, share_account_ids(kept_id))

        async with app_session(app) as session:
            # Участник удалён — его записи доступа уходят, приглашения счёта остаются.
            await session.execute(delete(User).where(User.id == member_id))
            await session.commit()
        async with app_session(app) as reader:
            member_shares = await scalar_values(reader, share_user_ids(member_id))
            kept_invites = await scalar_values(reader, invite_account_ids(kept_id))

        async with app_session(app) as session:
            # Владелец удалён — его счета, а с ними приглашения и доступы.
            await session.execute(delete(User).where(User.id == owner_id))
            await session.commit()
        async with app_session(app) as reader:
            remaining_accounts = [
                account_id
                for account_id in (removed_id, kept_id)
                if await reader.get(Account, account_id) is not None
            ]
            remaining_invites = await scalar_values(reader, invite_account_ids(kept_id))

    assert (removed_invites, removed_shares) == ([], [])
    assert kept_shares == [kept_id]
    assert (member_shares, kept_invites) == ([], [kept_id])
    assert (remaining_accounts, remaining_invites) == ([], [])
