"""Тесты обработчика `/start`: подтверждение запроса аккаунтом отправителя, отказы,
идемпотентность, не-личный чат и неразглашение данных при ошибках — через настоящий
диспетчер aiogram и бота с подменённой сессией Bot API."""

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from aiogram import Dispatcher
from aiogram.exceptions import TelegramAPIError
from aiogram.types import Update
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from app.bot import handlers
from app.bot.handlers import (
    LOGIN_APPROVED_TEXT,
    LOGIN_FAILED_TEXT,
    START_WITHOUT_TOKEN_TEXT,
    TOKEN_UNSUITABLE_TEXT,
    build_router,
)
from app.core.security import MAX_TELEGRAM_ID
from app.core.tokens import generate_token, hash_token
from app.models.base import utc_now
from app.models.telegram_login_request import (
    ApproveOutcome,
    LoginRequest,
    LoginRequestStatus,
    create_login_request,
)
from app.models.user import MAX_NAME_LENGTH
from tests.bot import TEST_USER_ID, ScriptedSession, make_bot, start_update
from tests.helpers import app_session, get_database, rendered_log, running

LOGGER_NAME = "app.bot.handlers"


async def add_pending_request(app: FastAPI, *, created_at: datetime | None = None) -> str:
    """Ожидающий запрос прямо в базе; возвращает открытый токен."""
    token = generate_token()
    async with app_session(app) as session:
        create_login_request(
            session,
            token=token,
            secret=generate_token(),
            now=created_at if created_at is not None else utc_now(),
            expires_seconds=300,
        )
        await session.commit()
    return token


async def stored_request(app: FastAPI, token: str) -> LoginRequest | None:
    async with app_session(app) as session:
        statement = select(LoginRequest).where(LoginRequest.token_hash == hash_token(token))
        return (await session.execute(statement)).scalars().first()


async def feed(app: FastAPI, session: ScriptedSession, update: dict[str, Any]) -> None:
    """Проводит обновление через диспетчер с теми же данными, что задаёт среда выполнения."""
    bot = make_bot(session)
    dispatcher = Dispatcher()
    dispatcher["session_factory"] = get_database(app).session_factory
    dispatcher.include_router(build_router())
    await dispatcher.feed_update(bot, Update.model_validate(update, context={"bot": bot}))


def handler_records(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [record for record in caplog.records if record.name == LOGGER_NAME]


async def test_start_with_pending_token_confirms_for_the_sender(app: FastAPI) -> None:
    """Сценарий «Начать по ссылке»: запрос подтверждён аккаунтом отправителя, бот ответил
    текстом успеха — в тот же чат."""
    async with running(app):
        token = await add_pending_request(app)
        session = ScriptedSession()

        await feed(app, session, start_update(token, first_name="Иван", last_name="Петров"))
        row = await stored_request(app, token)

    assert session.sent_texts() == [LOGIN_APPROVED_TEXT]
    assert session.called("sendMessage")[0]["chat_id"] == TEST_USER_ID
    assert row is not None
    assert row.status == LoginRequestStatus.APPROVED
    assert (row.telegram_id, row.name) == (TEST_USER_ID, "Иван Петров")
    assert row.approved_at is not None and row.used_at is None
    # Фильтр команды к Bot API не обращается: единственный вызов — ответ пользователю.
    assert session.names() == ["sendMessage"]


async def test_repeated_start_by_the_same_account_keeps_the_first_confirmation(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Сценарий «Тот же пользователь повторяет»: тот же текст успеха, состояние и привязка
    не изменились — момент подтверждения остался от первого нажатия."""
    moments = iter(
        [datetime(2026, 6, 1, 12, 0, tzinfo=UTC), datetime(2026, 6, 1, 12, 0, 5, tzinfo=UTC)]
    )
    monkeypatch.setattr(handlers, "utc_now", lambda: next(moments))
    async with running(app):
        token = await add_pending_request(app)
        session = ScriptedSession()

        await feed(app, session, start_update(token))
        await feed(app, session, start_update(token))
        row = await stored_request(app, token)

    assert session.sent_texts() == [LOGIN_APPROVED_TEXT, LOGIN_APPROVED_TEXT]
    assert row is not None
    assert (row.status, row.approved_at) == (
        LoginRequestStatus.APPROVED,
        datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
    )


@pytest.mark.parametrize(
    ("first_name", "last_name", "expected"),
    [
        ("Иван", None, "Иван"),
        ("Я" * 200, "ю" * 200, ("Я" * 200 + " " + "ю" * 200)[:MAX_NAME_LENGTH]),
        ("", None, f"Пользователь {TEST_USER_ID}"),
        ("", "", f"Пользователь {TEST_USER_ID}"),
        (" Иван ", " Петров ", "Иван Петров"),
    ],
    ids=["first-name-only", "long-name", "no-name", "blank-names", "padded"],
)
async def test_display_name_of_the_sender_is_bound(
    app: FastAPI, first_name: str, last_name: str | None, expected: str
) -> None:
    """Сценарии «Нет фамилии» и «Длинное имя» (усечение до 255 кодовых точек); без имени
    и фамилии — «Пользователь <id>»."""
    async with running(app):
        token = await add_pending_request(app)
        session = ScriptedSession()

        await feed(app, session, start_update(token, first_name=first_name, last_name=last_name))
        row = await stored_request(app, token)

    assert session.sent_texts() == [LOGIN_APPROVED_TEXT]
    assert row is not None
    assert row.name == expected
    assert len(row.name) <= MAX_NAME_LENGTH


async def test_start_without_token_gives_a_hint_without_touching_the_database(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Сценарий «Без токена»: подсказка начать из приложения; база не открывалась."""
    calls: list[str] = []

    async def spy(*args: Any, **kwargs: Any) -> ApproveOutcome:
        calls.append("approve")
        return ApproveOutcome.REJECTED

    monkeypatch.setattr(handlers, "approve_login_request", spy)
    async with running(app):
        session = ScriptedSession()
        await feed(app, session, start_update(None))
        await feed(app, session, start_update(None, prefix="/start   "))

    assert session.sent_texts() == [START_WITHOUT_TOKEN_TEXT, START_WITHOUT_TOKEN_TEXT]
    assert calls == []


@pytest.mark.parametrize(
    "argument",
    ["t" * 42, "t" * 44, "t" * 42 + "!", "t" * 42 + " " + "t", "t" * 40 + "%20t"],
    ids=["short", "long", "foreign-character", "space-inside", "encoded"],
)
async def test_unsuitable_argument_is_rejected_before_the_database(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, argument: str
) -> None:
    """Токен не по шаблону (42 символа, символ вне алфавита) — отказ без обращения к базе."""
    calls: list[str] = []

    async def spy(*args: Any, **kwargs: Any) -> ApproveOutcome:
        calls.append("approve")
        return ApproveOutcome.REJECTED

    monkeypatch.setattr(handlers, "approve_login_request", spy)
    async with running(app):
        session = ScriptedSession()
        await feed(app, session, start_update(argument))

    assert session.sent_texts() == [TOKEN_UNSUITABLE_TEXT]
    assert calls == []


async def test_unknown_expired_and_foreign_tokens_get_the_same_refusal(app: FastAPI) -> None:
    """Сценарии «Неизвестный токен», «Истёкший токен» и «Другой аккаунт»: один текст отказа
    для всех, привязка действующего запроса не меняется."""
    async with running(app):
        expired = await add_pending_request(app, created_at=utc_now() - timedelta(seconds=301))
        foreign = await add_pending_request(app)
        session = ScriptedSession()

        await feed(app, session, start_update(generate_token()))
        await feed(app, session, start_update(expired, first_name="Создатель"))
        await feed(app, session, start_update(foreign))
        await feed(
            app, session, start_update(foreign, user_id=TEST_USER_ID + 1, first_name="Другой")
        )
        expired_row, foreign_row = (
            await stored_request(app, expired),
            await stored_request(app, foreign),
        )

    assert session.sent_texts() == [
        TOKEN_UNSUITABLE_TEXT,
        TOKEN_UNSUITABLE_TEXT,
        LOGIN_APPROVED_TEXT,
        TOKEN_UNSUITABLE_TEXT,
    ]
    assert expired_row is not None and expired_row.status == LoginRequestStatus.PENDING
    assert foreign_row is not None
    assert (foreign_row.telegram_id, foreign_row.name) == (TEST_USER_ID, "Иван")


@pytest.mark.parametrize("user_id", [0, MAX_TELEGRAM_ID + 1], ids=["zero", "too-large"])
async def test_unsuitable_sender_id_is_rejected_before_the_database(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, user_id: int
) -> None:
    """Идентификатор отправителя вне диапазона колонки — отказ без обращения к базе."""
    calls: list[str] = []

    async def spy(*args: Any, **kwargs: Any) -> ApproveOutcome:
        calls.append("approve")
        return ApproveOutcome.REJECTED

    monkeypatch.setattr(handlers, "approve_login_request", spy)
    async with running(app):
        token = await add_pending_request(app)
        session = ScriptedSession()
        await feed(app, session, start_update(token, user_id=user_id))
        row = await stored_request(app, token)

    assert session.sent_texts() == [TOKEN_UNSUITABLE_TEXT]
    assert calls == []
    assert row is not None
    assert (row.status, row.telegram_id) == (LoginRequestStatus.PENDING, None)


async def test_message_in_a_group_chat_is_ignored(app: FastAPI) -> None:
    """Сценарий «Не личный чат»: бот не отвечает, запрос не подтверждён."""
    async with running(app):
        token = await add_pending_request(app)
        session = ScriptedSession()

        for chat_type in ("group", "supergroup", "channel"):
            await feed(app, session, start_update(token, chat_type=chat_type))
        row = await stored_request(app, token)

    assert session.calls == []
    assert row is not None
    assert (row.status, row.telegram_id) == (LoginRequestStatus.PENDING, None)


async def test_database_failure_is_reported_without_leaking_user_data(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «База недоступна при подтверждении»: текст «Не удалось выполнить вход»,
    запрос не подтверждён, в журнале — только класс ошибки без токена, имени, идентификатора
    и трейсбека."""

    async def failing(*args: Any, **kwargs: Any) -> ApproveOutcome:
        raise OperationalError(
            "UPDATE telegram_login_requests SET name=? WHERE token_hash=?",
            {"name": "Иван Петров", "telegram_id": TEST_USER_ID},
            Exception("database is locked"),
        )

    monkeypatch.setattr(handlers, "approve_login_request", failing)
    with caplog.at_level(logging.DEBUG, logger="app"):
        async with running(app):
            token = await add_pending_request(app)
            session = ScriptedSession()
            await feed(app, session, start_update(token))
            row = await stored_request(app, token)

    assert session.sent_texts() == [LOGIN_FAILED_TEXT]
    assert row is not None and row.status == LoginRequestStatus.PENDING
    records = handler_records(caplog)
    assert [record.levelno for record in records] == [logging.ERROR]
    log = rendered_log(caplog)
    assert "OperationalError" in log
    assert "Traceback" not in log
    for secret in (token, "Иван Петров", str(TEST_USER_ID), "database is locked"):
        assert secret not in log, secret


async def test_other_handler_error_is_reported_the_same_way(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Иная ошибка обработчика»: тот же текст, в журнале только класс ошибки,
    исключение не покинуло обработчик (иначе трейсбек записал бы aiogram)."""
    token = generate_token()

    async def failing(*args: Any, **kwargs: Any) -> ApproveOutcome:
        raise ValueError(f"boom {token} Иван")

    monkeypatch.setattr(handlers, "approve_login_request", failing)
    with caplog.at_level(logging.DEBUG, logger="app"):
        async with running(app):
            session = ScriptedSession()
            await feed(app, session, start_update(token))  # исключение наружу не вышло

    assert session.sent_texts() == [LOGIN_FAILED_TEXT]
    records = handler_records(caplog)
    assert [record.levelno for record in records] == [logging.ERROR]
    assert [record.exc_info for record in records] == [None]
    log = rendered_log(caplog)
    assert "ValueError" in log
    assert "Traceback" not in log
    assert token not in log
    assert "Иван" not in log


async def test_failed_reply_after_confirmation_keeps_the_confirmation(
    app: FastAPI, caplog: pytest.LogCaptureFixture
) -> None:
    """Ошибка отправки ответа после успешной фиксации журналируется классом исключения и не
    отменяет подтверждение — браузер всё равно получит токен."""
    with caplog.at_level(logging.DEBUG, logger="app"):
        async with running(app):
            token = await add_pending_request(app)
            session = ScriptedSession()
            session.script(
                "sendMessage", lambda method: TelegramAPIError(method, "Forbidden: bot blocked")
            )
            await feed(app, session, start_update(token))
            row = await stored_request(app, token)

    assert row is not None and row.status == LoginRequestStatus.APPROVED
    records = handler_records(caplog)
    assert [record.levelno for record in records] == [logging.ERROR]
    log = rendered_log(caplog)
    assert "TelegramAPIError" in log
    assert token not in log
    assert "Forbidden" not in log
