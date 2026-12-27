"""Запрос на вход через Telegram: модель таблицы `telegram_login_requests` и переходы
состояния — создание, подтверждение ботом (`/start <токен>`), потребление при выдаче токена
доступа и очистка истёкших.

Запрос связывает браузер с аккаунтом Telegram, пока у браузера нет идентичности: браузер
создаёт запрос и держит его токен и секрет, пользователь подтверждает запрос сообщением
боту, браузер получает токен доступа — один раз. В базе хранятся только хеши токена и
секрета (`app/core/tokens.py`): открытые значения показываются один раз, в ответе создания.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Any, cast

from sqlalchemy import BigInteger, String, Uuid, delete, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.security import MAX_TELEGRAM_ID
from app.core.tokens import TOKEN_HASH_LENGTH, hash_token
from app.models.base import Base, UTCDateTime
from app.models.user import MAX_NAME_LENGTH, fit_name


class LoginRequestStatus(StrEnum):
    """Состояние запроса на вход: `pending` → `approved` → `used`."""

    PENDING = "pending"
    APPROVED = "approved"
    USED = "used"


class LoginRequest(Base):
    """Запрос на вход через Telegram (таблица `telegram_login_requests`).

    Строка живёт от создания до `expires_at`; подтверждённый, но невостребованный до
    истечения запрос, так же как и ожидающий, больше ничего не даёт — отдельного состояния
    «истёк» нет, а срок проверяется условием в каждом переходе. Открытых значений в строке
    нет: `token_hash` ищет запрос при подтверждении и получении токена, `secret_hash`
    проверяет, что токен получает тот, кто создал запрос. Внешнего ключа к `users` нет:
    пользователь создаётся при выдаче токена доступа, а строка хранит только то, что
    пришло от бота (`telegram_id`, `name` — закрепляются при подтверждении).
    """

    __tablename__ = "telegram_login_requests"

    # `Uuid` переносим между СУБД: в SQLite хранится как CHAR(32), в JSON уходит строкой.
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # Уникальность дайджеста держит база (`uq_telegram_login_requests_token_hash`).
    token_hash: Mapped[str] = mapped_column(String(TOKEN_HASH_LENGTH), unique=True)
    secret_hash: Mapped[str] = mapped_column(String(TOKEN_HASH_LENGTH))
    status: Mapped[str] = mapped_column(String(8))
    # Метки времени — осознанные (UTC) и задаются приложением (`now`), а не базой.
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    # `index=True` (`ix_telegram_login_requests_expires_at`): очистка истёкших строк.
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    approved_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # Аккаунт и имя, закреплённые при подтверждении; `NULL` до него.
    telegram_id: Mapped[int | None] = mapped_column(BigInteger)
    name: Mapped[str | None] = mapped_column(String(MAX_NAME_LENGTH))


class ApproveOutcome(StrEnum):
    """Результат подтверждения запроса ботом."""

    APPROVED = "approved"  # ожидающий запрос подтверждён этим аккаунтом
    REPEATED = "repeated"  # тот же аккаунт повторяет — состояние не меняется
    REJECTED = "rejected"  # неизвестен, истёк, использован или подтверждён другим


@dataclass(frozen=True)
class Issued:
    """Запрос потреблён: токен доступа выдаётся этому аккаунту."""

    telegram_id: int
    name: str


@dataclass(frozen=True)
class Pending:
    """Запрос ещё ждёт подтверждения ботом."""


@dataclass(frozen=True)
class Gone:
    """Запроса больше нет: неизвестен, неверный секрет, истёк или уже использован."""


ConsumeOutcome = Issued | Pending | Gone


def create_login_request(
    session: AsyncSession,
    *,
    token: str,
    secret: str,
    now: datetime,
    expires_seconds: int,
) -> LoginRequest:
    """Добавляет запрос на вход в сессию (хеши вычисляются здесь) и возвращает его.

    Обе метки задаются от одного `now`: `created_at = now`, `expires_at = now + срок`, —
    поэтому разность меток равна сроку. Сессию не фиксирует — это делает маршрут.
    """
    request = LoginRequest(
        token_hash=hash_token(token),
        secret_hash=hash_token(secret),
        status=LoginRequestStatus.PENDING,
        created_at=now,
        expires_at=now + timedelta(seconds=expires_seconds),
    )
    session.add(request)
    return request


async def delete_expired_login_requests(session: AsyncSession, *, now: datetime) -> int:
    """Удаляет истёкшие запросы (независимо от состояния); возвращает число удалённых строк.

    Вызывается при создании нового запроса. Сессию не фиксирует — это делает маршрут.
    """
    statement = delete(LoginRequest).where(LoginRequest.expires_at < now)
    deleted = cast("CursorResult[Any]", await session.execute(statement))
    return deleted.rowcount


async def approve_login_request(
    session: AsyncSession, *, token: str, telegram_id: int, name: str, now: datetime
) -> ApproveOutcome:
    """Подтверждает ожидающий и неистёкший запрос аккаунтом отправителя `/start`.

    Один оператор `UPDATE … SET status = 'approved', … WHERE token_hash = ? AND
    status = 'pending' AND expires_at > ?`: затронута одна строка — `APPROVED`, и
    транзакция фиксируется здесь (обработчик бота не пишет ничего сверх подтверждения).
    Иначе читается состояние строки: подтверждён тем же аккаунтом и не истёк — `REPEATED`,
    всё прочее — `REJECTED`.

    Идемпотентность обязательна: aiogram подтверждает обновление следующим `getUpdates`,
    как правило раньше, чем завершится обработчик, поэтому доставка может повториться; и
    пользователь может нажать «Начать» повторно. Оба случая дают тот же исход без второй
    записи. Непригодный идентификатор (`0`, больше `MAX_TELEGRAM_ID`) отклоняется до
    обращения к базе. Откат после незатронувшего строку `UPDATE` освобождает блокировку
    записи SQLite до чтения.
    """
    if not 0 < telegram_id <= MAX_TELEGRAM_ID:
        return ApproveOutcome.REJECTED
    token_hash = hash_token(token)
    statement = (
        update(LoginRequest)
        .where(
            LoginRequest.token_hash == token_hash,
            LoginRequest.status == LoginRequestStatus.PENDING,
            LoginRequest.expires_at > now,
        )
        .values(
            status=LoginRequestStatus.APPROVED,
            telegram_id=telegram_id,
            name=fit_name(name),
            approved_at=now,
        )
    )
    updated = cast("CursorResult[Any]", await session.execute(statement))
    if updated.rowcount == 1:
        await session.commit()
        return ApproveOutcome.APPROVED
    await session.rollback()
    row = (
        await session.execute(
            select(
                LoginRequest.status,
                LoginRequest.telegram_id,
                LoginRequest.expires_at,
            ).where(LoginRequest.token_hash == token_hash)
        )
    ).first()
    repeated = (
        row is not None
        and row.status == LoginRequestStatus.APPROVED
        and row.telegram_id == telegram_id
        and row.expires_at is not None
        and row.expires_at > now
    )
    return ApproveOutcome.REPEATED if repeated else ApproveOutcome.REJECTED


async def consume_login_request(
    session: AsyncSession, *, token: str, secret: str, now: datetime
) -> ConsumeOutcome:
    """Потребляет подтверждённый запрос ради выдачи токена доступа.

    Один оператор `UPDATE … SET status = 'used', used_at = ? WHERE token_hash = ? AND
    secret_hash = ? AND status = 'approved' AND expires_at > ? RETURNING telegram_id, name`:
    предъявленные значения ни с чем не сравниваются в Python — база ищет по вычисленным из
    них дайджестам, а условный оператор под блокировкой записи SQLite делает потребление
    однократным и при параллельных запросах.

    `Issued` — строка затронута; сессию НЕ фиксирует: потребление и создание пользователя
    фиксируются одним `commit` вместе с выдачей токена, и сбой базы откатывает оба.
    Строка не затронута — читается состояние: ещё ждёт подтверждения — `Pending`, всё
    прочее (неизвестен, неверный секрет, истёк, использован) — `Gone`. Ожидание ищется по
    обоим дайджестам: предъявитель с неверным секретом получает тот же отказ, что и по
    неизвестному токену, — существование ожидающего запроса не раскрывается, а токен
    запроса входит в глубокую ссылку открыто.
    """
    token_hash, secret_hash = hash_token(token), hash_token(secret)
    statement = (
        update(LoginRequest)
        .where(
            LoginRequest.token_hash == token_hash,
            LoginRequest.secret_hash == secret_hash,
            LoginRequest.status == LoginRequestStatus.APPROVED,
            LoginRequest.expires_at > now,
        )
        .values(status=LoginRequestStatus.USED, used_at=now)
        .returning(LoginRequest.telegram_id, LoginRequest.name)
    )
    row = (await session.execute(statement)).first()
    if row is not None and row.telegram_id is not None and row.name is not None:
        return Issued(telegram_id=row.telegram_id, name=row.name)
    await session.rollback()
    pending = (
        await session.execute(
            select(LoginRequest.id).where(
                LoginRequest.token_hash == token_hash,
                LoginRequest.secret_hash == secret_hash,
                LoginRequest.status == LoginRequestStatus.PENDING,
                LoginRequest.expires_at > now,
            )
        )
    ).first()
    return Pending() if pending is not None else Gone()
