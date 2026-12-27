"""Тесты запроса на вход без HTTP: строка хранит только хеши, подтверждение ботом
(идемпотентность и отказы), потребление при выдаче токена (однократность, неверный секрет,
параллельные запросы) и очистка истёкших строк."""

import asyncio
import re
from datetime import UTC, datetime, timedelta

from fastapi import FastAPI
from sqlalchemy import select

from app.core.security import MAX_TELEGRAM_ID
from app.core.tokens import TOKEN_HASH_LENGTH, generate_token, hash_token
from app.models.telegram_login_request import (
    ApproveOutcome,
    ConsumeOutcome,
    Gone,
    Issued,
    LoginRequest,
    LoginRequestStatus,
    Pending,
    approve_login_request,
    consume_login_request,
    create_login_request,
    delete_expired_login_requests,
)
from tests.helpers import UTC_OFFSET, app_session, running
from tests.telegram import unique_telegram_id

NOW = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)
TTL = timedelta(seconds=300)
HEX_DIGITS = re.compile(r"[0-9a-f]{64}")


async def add_request(
    app: FastAPI,
    *,
    created_at: datetime = NOW,
    expires_seconds: int = 300,
) -> tuple[str, str]:
    """Создаёт запрос функцией модели и фиксирует; возвращает открытые токен и секрет."""
    token, secret = generate_token(), generate_token()
    async with app_session(app) as session:
        create_login_request(
            session, token=token, secret=secret, now=created_at, expires_seconds=expires_seconds
        )
        await session.commit()
    return token, secret


async def stored_request(app: FastAPI, token: str) -> LoginRequest | None:
    """Строка запроса по хешу открытого токена; `None` — запроса нет."""
    async with app_session(app) as session:
        statement = select(LoginRequest).where(LoginRequest.token_hash == hash_token(token))
        return (await session.execute(statement)).scalars().first()


async def approve(
    app: FastAPI, token: str, *, telegram_id: int, name: str = "Иван Петров", now: datetime = NOW
) -> ApproveOutcome:
    async with app_session(app) as session:
        return await approve_login_request(
            session, token=token, telegram_id=telegram_id, name=name, now=now
        )


async def consume(
    app: FastAPI, token: str, secret: str, *, now: datetime = NOW, commit: bool = False
) -> ConsumeOutcome:
    """Потребление в собственной сессии — как в маршруте; `commit` — вместе с выдачей токена."""
    async with app_session(app) as session:
        outcome = await consume_login_request(session, token=token, secret=secret, now=now)
        if commit and isinstance(outcome, Issued):
            await session.commit()
        return outcome


async def test_created_request_stores_only_hashes(app: FastAPI) -> None:
    """Созданный запрос: в строке нет открытых токена и секрета — только их дайджесты по 64
    шестнадцатеричные цифры; состояние `pending`, срок отсчитан от одного момента, моменты
    подтверждения и потребления и данные аккаунта — `NULL`."""
    async with running(app):
        token, secret = await add_request(app)
        row = await stored_request(app, token)

    assert row is not None
    values = {column.name: getattr(row, column.name) for column in LoginRequest.__table__.columns}
    for value in values.values():
        assert token not in str(value)
        assert secret not in str(value)
    assert row.token_hash == hash_token(token)
    assert HEX_DIGITS.fullmatch(row.token_hash)
    assert row.secret_hash == hash_token(secret)
    assert len(row.secret_hash) == TOKEN_HASH_LENGTH
    assert row.status == LoginRequestStatus.PENDING
    assert row.created_at == NOW
    assert row.created_at.utcoffset() == UTC_OFFSET
    assert row.expires_at == NOW + TTL
    assert (row.approved_at, row.used_at, row.telegram_id, row.name) == (None, None, None, None)


async def test_approval_binds_the_sender_and_is_idempotent(app: FastAPI) -> None:
    """Ожидающий запрос подтверждается аккаунтом отправителя; повтор тем же аккаунтом —
    `REPEATED` без изменения строки; другой аккаунт, неизвестный токен и непригодный
    идентификатор — `REJECTED`, привязка не меняется."""
    user, stranger = unique_telegram_id(), unique_telegram_id()
    async with running(app):
        token, _ = await add_request(app)

        assert await approve(app, token, telegram_id=user) is ApproveOutcome.APPROVED

        row = await stored_request(app, token)
        assert row is not None
        assert row.status == LoginRequestStatus.APPROVED
        assert (row.telegram_id, row.name, row.approved_at, row.used_at) == (
            user,
            "Иван Петров",
            NOW,
            None,
        )

        later = NOW + timedelta(seconds=5)
        assert (
            await approve(app, token, telegram_id=user, name="Другое имя", now=later)
            is ApproveOutcome.REPEATED
        )
        row = await stored_request(app, token)
        assert row is not None
        assert (row.status, row.name, row.approved_at) == (
            LoginRequestStatus.APPROVED,
            "Иван Петров",
            NOW,
        )

        assert await approve(app, token, telegram_id=stranger, now=later) is ApproveOutcome.REJECTED
        assert await approve(app, generate_token(), telegram_id=stranger) is ApproveOutcome.REJECTED
        row = await stored_request(app, token)
        assert row is not None
        assert (row.telegram_id, row.name) == (user, "Иван Петров")

        async with app_session(app) as session:
            fresh, _ = await add_request(app)
            for unfit in (0, -1, MAX_TELEGRAM_ID + 1):
                assert (
                    await approve_login_request(
                        session, token=fresh, telegram_id=unfit, name="Иван", now=NOW
                    )
                    is ApproveOutcome.REJECTED
                ), unfit
        row = await stored_request(app, fresh)
        assert row is not None
        assert row.status == LoginRequestStatus.PENDING


async def test_expired_request_is_neither_approved_nor_consumed(app: FastAPI) -> None:
    """Истёкший запрос не подтверждается; подтверждённый до истечения — не отдаёт токен
    после истечения срока."""
    user = unique_telegram_id()
    async with running(app):
        expired, _ = await add_request(app, created_at=NOW - TTL - timedelta(seconds=1))
        expiring, secret = await add_request(app, created_at=NOW - TTL + timedelta(seconds=10))

        assert await approve(app, expired, telegram_id=user) is ApproveOutcome.REJECTED
        row = await stored_request(app, expired)
        assert row is not None
        assert (row.status, row.telegram_id) == (LoginRequestStatus.PENDING, None)

        assert (
            await approve(app, expiring, telegram_id=user, now=NOW - timedelta(seconds=5))
            is ApproveOutcome.APPROVED
        )
        assert await consume(app, expiring, secret, now=NOW + timedelta(seconds=11)) == Gone()


async def test_consumption_issues_the_bound_account_exactly_once(app: FastAPI) -> None:
    """До подтверждения — `Pending`, а с неверным секретом — `Gone`, как по неизвестному
    токену: ожидающий запрос не выдаётся предъявителю без секрета. После подтверждения с
    неверным секретом — `Gone`, и запрос остаётся подтверждённым; с верными токеном и
    секретом — `Issued` с закреплёнными аккаунтом и именем, строка становится `used`;
    повторно и с неизвестным токеном — `Gone`."""
    user = unique_telegram_id()
    async with running(app):
        token, secret = await add_request(app)

        assert await consume(app, token, secret) == Pending()
        assert await consume(app, token, generate_token()) == Gone()
        row = await stored_request(app, token)
        assert row is not None and row.status == LoginRequestStatus.PENDING
        assert await approve(app, token, telegram_id=user) is ApproveOutcome.APPROVED

        assert await consume(app, token, generate_token()) == Gone()
        row = await stored_request(app, token)
        assert row is not None
        assert (row.status, row.used_at) == (LoginRequestStatus.APPROVED, None)

        issued_at = NOW + timedelta(seconds=1)
        assert await consume(app, token, secret, now=issued_at, commit=True) == Issued(
            telegram_id=user, name="Иван Петров"
        )
        row = await stored_request(app, token)
        assert row is not None
        assert (row.status, row.used_at) == (LoginRequestStatus.USED, issued_at)

        assert await consume(app, token, secret, now=NOW + timedelta(seconds=2)) == Gone()
        assert await consume(app, generate_token(), secret) == Gone()


async def test_parallel_consumptions_issue_exactly_once(app: FastAPI) -> None:
    """Десять одновременных потреблений подтверждённого запроса: ровно одно `Issued`,
    остальные `Gone`; строка использована один раз."""
    user = unique_telegram_id()
    async with running(app):
        token, secret = await add_request(app)
        assert await approve(app, token, telegram_id=user) is ApproveOutcome.APPROVED

        outcomes = await asyncio.gather(
            *(consume(app, token, secret, commit=True) for _ in range(10))
        )

        assert [o for o in outcomes if isinstance(o, Issued)] == [
            Issued(telegram_id=user, name="Иван Петров")
        ]
        assert all(isinstance(o, (Issued, Gone)) for o in outcomes)
        row = await stored_request(app, token)
        assert row is not None
        assert row.status == LoginRequestStatus.USED


async def test_cleanup_deletes_only_expired_requests(app: FastAPI) -> None:
    """Очистка удаляет и ожидающие, и подтверждённые истёкшие строки и не трогает действующие."""
    user = unique_telegram_id()
    # Момент очистки далеко в прошлом: строки других тестов с более поздним сроком остаются.
    cleanup_at = NOW - timedelta(days=10)
    async with running(app):
        expired_pending, _ = await add_request(
            app, created_at=cleanup_at - TTL - timedelta(seconds=1)
        )
        expired_approved, _ = await add_request(
            app, created_at=cleanup_at - TTL - timedelta(seconds=60)
        )
        live, _ = await add_request(app, created_at=cleanup_at)
        assert (
            await approve(
                app, expired_approved, telegram_id=user, now=cleanup_at - timedelta(seconds=120)
            )
            is ApproveOutcome.APPROVED
        )

        async with app_session(app) as session:
            deleted = await delete_expired_login_requests(session, now=cleanup_at)
            await session.commit()

        assert deleted == 2
        assert await stored_request(app, expired_pending) is None
        assert await stored_request(app, expired_approved) is None
        assert await stored_request(app, live) is not None


async def test_session_left_to_the_route_after_issuing(app: FastAPI) -> None:
    """`consume_login_request` не фиксирует сам: без `commit` маршрута потребление
    откатывается, и запрос остаётся подтверждённым — сбой базы при выдаче токена не теряет
    подтверждение."""
    user = unique_telegram_id()
    async with running(app):
        token, secret = await add_request(app)
        assert await approve(app, token, telegram_id=user) is ApproveOutcome.APPROVED

        async with app_session(app) as session:
            outcome = await consume_login_request(session, token=token, secret=secret, now=NOW)
            assert outcome == Issued(telegram_id=user, name="Иван Петров")
            # Сессия закрывается без фиксации — как при сбое базы в маршруте.

        row = await stored_request(app, token)
        assert row is not None
        assert (row.status, row.used_at) == (LoginRequestStatus.APPROVED, None)
