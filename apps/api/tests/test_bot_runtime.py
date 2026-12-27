"""Тесты среды выполнения бота: подключение и опрос сообщений, готовность входа, повтор
при сетевой ошибке, остановка и отказ при непригодном токене — с подменённой сессией
Bot API (без сети)."""

import asyncio
import logging
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from aiogram import Dispatcher
from aiogram.exceptions import TelegramNetworkError, TelegramUnauthorizedError
from fastapi import FastAPI
from sqlalchemy import select

import app.bot.runtime as runtime_module
from app.bot.handlers import LOGIN_APPROVED_TEXT
from app.bot.runtime import BotRuntime
from app.core.config import Settings
from app.core.tokens import generate_token, hash_token
from app.main import create_app
from app.models.base import utc_now
from app.models.telegram_login_request import (
    LoginRequest,
    LoginRequestStatus,
    create_login_request,
)
from tests.bot import TEST_USER_ID, ScriptedSession, start_update
from tests.helpers import (
    BASE_URL,
    TEST_BOT_TOKEN,
    app_session,
    make_test_settings,
    rendered_log,
    running,
)

NETWORK_ERROR = "ClientConnectorError: Cannot connect to host api.telegram.org:443 ssl:default"
WAIT_TIMEOUT_SECONDS = 3.0


def polling_settings(**overrides: Any) -> Settings:
    return make_test_settings(telegram_bot_updates="polling", **overrides)


async def wait_until(predicate: Callable[[], bool], timeout: float = WAIT_TIMEOUT_SECONDS) -> None:
    """Ждёт условия, опрашивая его в цикле событий; по истечении времени — отказ теста."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        assert loop.time() < deadline, "условие не наступило за отведённое время"
        await asyncio.sleep(0.01)


def runtime_of(app: FastAPI) -> BotRuntime:
    runtime: BotRuntime = app.state.bot_runtime
    return runtime


async def test_polling_starts_and_bot_becomes_ready(bot_api: ScriptedSession) -> None:
    """Сценарий «Запуск с опросом»: lifespan завершает старт до первого вызова Bot API;
    затем выполнены `deleteWebhook` без `drop_pending_updates`, `getMe` и `getUpdates`
    долгим опросом, и бот готов к входу. Имя бота хранится в памяти и повторно не
    запрашивается."""
    app = create_app(polling_settings())

    async with running(app):
        runtime = runtime_of(app)
        assert bot_api.calls == []
        await wait_until(lambda: runtime.ready)

        assert bot_api.names()[:3] == ["deleteWebhook", "getMe", "getUpdates"]
        delete = bot_api.called("deleteWebhook")[0]
        assert delete.get("drop_pending_updates") is not True
        assert runtime.username == "budgen_test_bot"
        assert bot_api.names().count("getMe") == 1
        calls = len(bot_api.calls)

    # Сценарий «Останов сервиса»: опрос прекращён, новых запросов обновлений нет,
    # соединение с Bot API закрыто, готовность сброшена.
    await asyncio.sleep(0.05)
    assert len(bot_api.calls) == calls
    assert bot_api.closed
    assert (runtime.ready, runtime.username) == (False, None)


async def test_unauthorized_bot_token_stops_the_bot_without_retry(
    bot_api: ScriptedSession, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Неверный токен бота»: одна запись ERROR с классом исключения и без значения
    токена; попыток нет; остальные запросы сервис обрабатывает; остановка не бросает."""
    bot_api.script(
        "deleteWebhook", lambda method: TelegramUnauthorizedError(method, "Unauthorized")
    )
    app = create_app(polling_settings())

    with caplog.at_level(logging.DEBUG, logger="app"):
        async with running(app):
            runtime = runtime_of(app)
            await asyncio.sleep(0.05)
            assert (runtime.ready, runtime.username) == (False, None)
            assert bot_api.names() == ["deleteWebhook"]
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
                response = await client.get("/api/health")

    assert response.status_code == 200
    assert bot_api.closed
    log = rendered_log(caplog)
    assert log.count("TelegramUnauthorizedError") == 1
    assert TEST_BOT_TOKEN not in log


@pytest.mark.parametrize(
    ("failed_method", "expected_calls"),
    [
        ("deleteWebhook", ["deleteWebhook", "deleteWebhook", "getMe", "getUpdates"]),
        ("getMe", ["deleteWebhook", "getMe", "deleteWebhook", "getMe", "getUpdates"]),
    ],
    ids=["delete-webhook", "get-me"],
)
async def test_network_error_on_any_connection_step_is_retried(
    bot_api: ScriptedSession,
    caplog: pytest.LogCaptureFixture,
    failed_method: str,
    expected_calls: list[str],
) -> None:
    """Сценарий «Bot API недоступен при старте»: подключение повторяется на любом шаге;
    в журнале — класс ошибки без значения токена; после восстановления связи опрос идёт."""
    bot_api.script(failed_method, lambda method: TelegramNetworkError(method, NETWORK_ERROR))
    app = create_app(polling_settings())

    with caplog.at_level(logging.DEBUG, logger="app"):
        async with running(app):
            runtime = runtime_of(app)
            await wait_until(lambda: runtime.ready)

            assert bot_api.names()[: len(expected_calls)] == expected_calls
            assert runtime.username == "budgen_test_bot"

    log = rendered_log(caplog)
    assert log.count("TelegramNetworkError") == 1
    assert TEST_BOT_TOKEN not in log


async def test_polling_failure_resets_readiness_and_is_logged_once(
    bot_api: ScriptedSession, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Остановлен после ошибки»: исключение из опроса — одна запись ERROR с классом
    исключения, готовность сброшена (вход отвечает 503), сервис работает."""

    async def broken(self: Dispatcher, *bots: Any, **kwargs: Any) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(Dispatcher, "start_polling", broken)
    app = create_app(polling_settings())

    with caplog.at_level(logging.DEBUG, logger="app"):
        async with running(app):
            runtime = runtime_of(app)
            await asyncio.sleep(0.05)
            assert (runtime.ready, runtime.username) == (False, None)
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
                response = await client.get("/api/health")

    assert response.status_code == 200
    log = rendered_log(caplog)
    assert log.count("RuntimeError") == 1


async def test_updates_off_never_touches_bot_api(monkeypatch: pytest.MonkeyPatch) -> None:
    """Сценарий «Опрос выключен»: при старте и работе сервиса нет ни одного обращения
    к Bot API — сессия даже не создаётся."""

    def forbidden() -> Any:
        raise AssertionError("сессия Bot API создана при выключенном опросе")

    monkeypatch.setattr(runtime_module, "create_session", forbidden)
    app = create_app(make_test_settings())

    async with running(app):
        assert not hasattr(app.state, "bot_runtime")


async def test_update_is_delivered_to_the_login_handler_by_polling(
    bot_api: ScriptedSession, make_settings: Callable[..., Settings]
) -> None:
    """Сообщения опроса доходят до обработчика: `/start <токен>` подтверждают запрос, бот
    отвечает текстом успеха."""
    app = create_app(make_settings(telegram_bot_updates="polling"))
    token = generate_token()
    async with running(app):
        runtime = runtime_of(app)
        await wait_until(lambda: runtime.ready)
        async with app_session(app) as session:
            create_login_request(
                session,
                token=token,
                secret=generate_token(),
                now=utc_now(),
                expires_seconds=300,
            )
            await session.commit()

        bot_api.push_update(start_update(token, first_name="Иван", last_name="Петров"))
        await wait_until(lambda: len(bot_api.called("sendMessage")) == 1)
        async with app_session(app) as session:
            row = (
                (
                    await session.execute(
                        select(LoginRequest).where(LoginRequest.token_hash == hash_token(token))
                    )
                )
                .scalars()
                .first()
            )

    assert bot_api.sent_texts() == [LOGIN_APPROVED_TEXT]
    assert row is not None
    assert (row.status, row.telegram_id, row.name) == (
        LoginRequestStatus.APPROVED,
        TEST_USER_ID,
        "Иван Петров",
    )
