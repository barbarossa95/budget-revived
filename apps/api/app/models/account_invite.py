"""Приглашение к счёту: модель таблицы `account_invites`, функции токена приглашения
(генерация и хеш), доступ к данным (подсчёт, создание, список, отзыв, поиск по токену)
и присоединение по приглашению — запись участника счёта."""

import hashlib
import secrets
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any, cast

from sqlalchemy import ColumnElement, ForeignKey, String, Uuid, func, literal, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.models.account import AccountShare
from app.models.base import Base, UTCDateTime, utc_now

# Число случайных байтов токена: 256 бит энтропии. `secrets.token_urlsafe` кодирует их
# 43 символами алфавита `A–Z a–z 0–9 - _` (без `=`) — токен вставляется в путь
# `/join/<token>` и в параметр `startapp` ссылки Telegram без кодирования.
INVITE_TOKEN_BYTES = 32
# Длина шестнадцатеричного дайджеста SHA-256 — ширина колонки `token_hash`.
INVITE_TOKEN_HASH_LENGTH = 64
# Правило продукта: у одного счёта не более 20 активных (не отозванных и не истёкших)
# приглашений. Константа, а не настройка: срок приглашения меняют при эксплуатации,
# предел — правило. Сверх предела создание приглашения отвечает 409.
MAX_ACTIVE_INVITES_PER_ACCOUNT = 20


class AccountInvite(Base):
    """Приглашение к счёту по ссылке (таблица `account_invites`).

    Хранится только хеш токена (`token_hash`, SHA-256): открытый токен показывается один
    раз — в ответе создания. Приложению токен нужен лишь в момент присоединения, где
    достаточно сравнить дайджест. Приглашение активно, пока `revoked_at IS NULL` и
    `expires_at` не наступил; отозванные и истёкшие строки не удаляются. Внешние ключи —
    с каскадом: удаление счёта или пользователя снимает его приглашения.
    """

    __tablename__ = "account_invites"

    # `Uuid` переносим между СУБД: в SQLite хранится как CHAR(32), в JSON уходит строкой.
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # `index=True` (`ix_account_invites_account_id`): подсчёт и список активных
    # приглашений фильтруются по счёту.
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), index=True
    )
    # Уникальность дайджеста держит база (`uq_account_invites_token_hash`).
    token_hash: Mapped[str] = mapped_column(String(INVITE_TOKEN_HASH_LENGTH), unique=True)
    # Владелец, создавший приглашение (диагностика; в ответы не входит).
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    # Момент отзыва или `NULL`, пока приглашение не отозвано.
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


def generate_invite_token() -> str:
    """Случайный токен приглашения: 43 символа `A–Z a–z 0–9 - _`, 256 бит энтропии."""
    return secrets.token_urlsafe(INVITE_TOKEN_BYTES)


def hash_invite_token(token: str) -> str:
    """Дайджест токена для хранения и поиска: SHA-256, 64 младших шестнадцатеричные цифры.

    Соль и медленная функция не нужны: токен — не пароль, а равномерно случайные 256 бит,
    к которым неприменимы перебор по словарю и радужные таблицы.
    """
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _active_conditions(now: datetime) -> list[ColumnElement[bool]]:
    """Условие «приглашение активно» — одно для подсчёта, списка, отзыва, поиска по токену
    и вставки участника: не отозвано и срок не истёк."""
    return [AccountInvite.revoked_at.is_(None), AccountInvite.expires_at > now]


async def count_active_invites(
    session: AsyncSession, *, account_id: uuid.UUID, now: datetime
) -> int:
    """Число активных приглашений счёта — для проверки предела перед созданием."""
    statement = (
        select(func.count())
        .select_from(AccountInvite)
        .where(AccountInvite.account_id == account_id, *_active_conditions(now))
    )
    return (await session.execute(statement)).scalar_one()


def create_account_invite(
    session: AsyncSession,
    *,
    account_id: uuid.UUID,
    created_by: uuid.UUID,
    token: str,
    now: datetime,
    expires_seconds: int,
) -> AccountInvite:
    """Добавляет приглашение в сессию (хеш вычисляется здесь) и возвращает его.

    Обе метки задаются от одного `now`: `created_at = now`, `expires_at = now + срок` —
    значение по умолчанию колонки не используется, иначе разность меток не равнялась бы
    сроку. Сессию не фиксирует — это делает маршрут; после фиксации у объекта заполнен
    `id`.
    """
    invite = AccountInvite(
        account_id=account_id,
        created_by=created_by,
        token_hash=hash_invite_token(token),
        created_at=now,
        expires_at=now + timedelta(seconds=expires_seconds),
    )
    session.add(invite)
    return invite


async def list_active_invites(
    session: AsyncSession, *, account_id: uuid.UUID, now: datetime
) -> Sequence[AccountInvite]:
    """Активные приглашения счёта — по возрастанию времени создания, при равном — по `id`."""
    statement = (
        select(AccountInvite)
        .where(AccountInvite.account_id == account_id, *_active_conditions(now))
        .order_by(AccountInvite.created_at, AccountInvite.id)
    )
    return (await session.execute(statement)).scalars().all()


async def revoke_account_invite(
    session: AsyncSession, *, account_id: uuid.UUID, invite_id: uuid.UUID, now: datetime
) -> int:
    """Отзывает активное приглашение счёта; возвращает число отозванных строк.

    Один оператор `UPDATE … WHERE id = ? AND account_id = ? AND <активно>`: 1 — отозвано,
    0 — приглашение неизвестно, уже отозвано, истекло или принадлежит другому счёту
    (маршрут отвечает 404, не раскрывая его существования). Сессию не фиксирует.
    """
    statement = (
        update(AccountInvite)
        .where(
            AccountInvite.id == invite_id,
            AccountInvite.account_id == account_id,
            *_active_conditions(now),
        )
        .values(revoked_at=now)
    )
    revoked = cast("CursorResult[Any]", await session.execute(statement))
    return revoked.rowcount


async def revoke_active_invites(
    session: AsyncSession, *, account_id: uuid.UUID, now: datetime
) -> int:
    """Отзывает все активные приглашения счёта; возвращает число отозванных строк.

    Тот же оператор, что `revoke_account_invite`, без условия по идентификатору.
    Вызывается удалением участника: действующая ссылка возвращала бы удалённого
    автоматически. Сессию не фиксирует — удаление и отзыв фиксируются одним `commit`.
    """
    statement = (
        update(AccountInvite)
        .where(AccountInvite.account_id == account_id, *_active_conditions(now))
        .values(revoked_at=now)
    )
    revoked = cast("CursorResult[Any]", await session.execute(statement))
    return revoked.rowcount


async def find_active_invite(
    session: AsyncSession, *, token_hash: str, now: datetime
) -> AccountInvite | None:
    """Активное приглашение по хешу токена; `None` — токен неизвестен, отозван или истёк.

    Все три исхода решаются одним оператором: ни тело ответа, ни путь выполнения их
    не различают. Предъявленный токен ни с чем не сравнивается — база ищет по вычисленному
    из него дайджесту.
    """
    statement = select(AccountInvite).where(
        AccountInvite.token_hash == token_hash, *_active_conditions(now)
    )
    return (await session.execute(statement)).scalar_one_or_none()


async def add_account_member(
    session: AsyncSession, *, invite_id: uuid.UUID, user_id: uuid.UUID, now: datetime
) -> bool:
    """Делает пользователя участником счёта приглашения, пока приглашение активно;
    `True` — запись добавлена, `False` — пользователь уже участник либо приглашение
    больше не действует.

    Один оператор `INSERT INTO account_shares … SELECT … WHERE <приглашение активно>
    ON CONFLICT DO NOTHING`. Вставка условна и условие проверяется в момент записи:
    удаление участника отзывает приглашения счёта в той же фиксации, и присоединение,
    прочитавшее приглашение до этой фиксации, не возвращает пользователя в счёт —
    оператор не находит действующего приглашения. Чтение приглашения и запись не
    разделены окном: чтение до фиксации удаления, запись после — исход тот же, что
    у присоединения после удаления. По составному первичному ключу ошибок уникальности
    не бывает, существовавшая запись не трогается — `created_at` участника не меняется.
    `False` неоднозначен (конфликт или отозванное приглашение): вызывающий маршрут
    различает исходы повторным поиском приглашения. Сессию не фиксирует — это делает
    маршрут.
    """
    statement = (
        sqlite_insert(AccountShare)
        .from_select(
            ["account_id", "user_id", "created_at"],
            select(
                AccountInvite.account_id, literal(user_id, Uuid), literal(now, UTCDateTime)
            ).where(AccountInvite.id == invite_id, *_active_conditions(now)),
        )
        .on_conflict_do_nothing(index_elements=[AccountShare.account_id, AccountShare.user_id])
    )
    inserted = cast("CursorResult[Any]", await session.execute(statement))
    return inserted.rowcount == 1
