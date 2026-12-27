"""Помощники тестов бота: сессия Bot API без сети (записывает вызовы и отвечает по
сценарию), заготовка ответа `getMe` и построение сообщений Telegram.

`ScriptedSession` — подкласс `aiogram.client.session.base.BaseSession`: ответ собирается
штатной `check_response` aiogram, поэтому модели проверяются так же, как при настоящих
ответах. `getUpdates` висит, как долгий опрос, пока тест не передаст обновление
(`push_update`), — или пока опрос не остановят.
"""

import asyncio
import json
from collections.abc import AsyncGenerator, Callable
from typing import Any

from aiogram import Bot
from aiogram.client.session.base import BaseSession
from aiogram.methods import TelegramMethod
from aiogram.methods.base import TelegramType
from fastapi import FastAPI
from pytest import MonkeyPatch

import app.bot.runtime as runtime_module
from app.bot.runtime import BotRuntime
from tests.helpers import TEST_BOT_TOKEN

TEST_BOT_ID = 1234567890
TEST_BOT_USERNAME = "budgen_test_bot"
TEST_USER_ID = 279_058_397

# Ответ `getMe`: все обязательные поля `BotFullInfo` (Bot API 10.5).
BOT_ME: dict[str, Any] = {
    "id": TEST_BOT_ID,
    "is_bot": True,
    "first_name": "Budgen",
    "username": TEST_BOT_USERNAME,
    "can_join_groups": False,
    "can_read_all_group_messages": False,
    "supports_guest_queries": False,
    "supports_inline_queries": False,
    "needs_inline_query_location": False,
    "can_connect_to_business": False,
    "has_main_web_app": False,
    "has_topics_enabled": False,
    "allows_users_to_create_topics": False,
    "has_topic_sidebar": False,
    "can_manage_bots": False,
    "supports_join_request_queries": False,
}
# Ответ `sendMessage` на сообщение бота: минимальное сообщение.
SENT_MESSAGE: dict[str, Any] = {
    "message_id": 1,
    "date": 1700000000,
    "chat": {"id": TEST_USER_ID, "type": "private"},
}
DEFAULT_RESULTS: dict[str, Any] = {
    "getMe": BOT_ME,
    "sendMessage": SENT_MESSAGE,
}

# Ответ по сценарию: код состояния и результат, исключение или функция, которая получает
# метод и возвращает то или другое.
Answer = tuple[int, Any] | BaseException | Callable[[TelegramMethod[Any]], "Answer"]


class ScriptedSession(BaseSession):
    """Сессия Bot API без сети: записывает каждый вызов и отвечает по сценарию."""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.closed = False
        self.answers: dict[str, list[Answer]] = {}
        self._updates: list[dict[str, Any]] = []
        self._updates_ready: asyncio.Event | None = None

    def _ready_event(self) -> asyncio.Event:
        """Событие «есть обновление»; создаётся при первом обращении — уже в цикле событий."""
        if self._updates_ready is None:
            self._updates_ready = asyncio.Event()
        return self._updates_ready

    def script(self, method: str, *answers: Answer) -> None:
        """Ответы на ближайшие вызовы метода — по одному на вызов; дальше — ответ по умолчанию."""
        self.answers.setdefault(method, []).extend(answers)

    def push_update(self, update: dict[str, Any]) -> None:
        """Передаёт обновление следующему `getUpdates` — как сервер Telegram."""
        self._updates.append(update)
        self._ready_event().set()

    def names(self) -> list[str]:
        """Методы Bot API в порядке вызовов."""
        return [name for name, _ in self.calls]

    def called(self, method: str) -> list[dict[str, Any]]:
        """Параметры каждого вызова метода (только заданные явно)."""
        return [params for name, params in self.calls if name == method]

    def sent_texts(self) -> list[str]:
        """Тексты отправленных ботом сообщений — в порядке отправки."""
        return [str(params["text"]) for params in self.called("sendMessage")]

    async def make_request(
        self, bot: Bot, method: TelegramMethod[TelegramType], timeout: int | None = None
    ) -> TelegramType:
        name = type(method).__api_method__
        self.calls.append((name, method.model_dump(exclude_unset=True)))
        queue = self.answers.get(name)
        if queue:
            answer = queue.pop(0)
            if callable(answer):
                answer = answer(method)
            if isinstance(answer, BaseException):
                raise answer
            if not isinstance(answer, tuple):
                raise TypeError(f"сценарий вернул непригодный ответ: {answer!r}")
            status, result = answer
            return self._respond(bot, method, status, result)
        if name == "getUpdates":
            # Долгий опрос: висит до обновления или до отмены при остановке опроса.
            ready = self._ready_event()
            await ready.wait()
            updates = self._updates[:]
            self._updates.clear()
            ready.clear()
            return self._respond(bot, method, 200, updates)
        return self._respond(bot, method, 200, DEFAULT_RESULTS.get(name, True))

    def _respond(self, bot: Bot, method: TelegramMethod[Any], status: int, result: Any) -> Any:
        content = json.dumps({"ok": status == 200, "result": result, "description": "stub"})
        return self.check_response(bot, method, status, content).result

    async def close(self) -> None:
        self.closed = True

    async def stream_content(
        self,
        url: str,
        headers: dict[str, Any] | None = None,
        timeout: int = 30,
        chunk_size: int = 65536,
        raise_for_status: bool = True,
    ) -> AsyncGenerator[bytes]:
        yield b""


def make_bot(session: BaseSession) -> Bot:
    """Бот с заданной сессией (токен — фиктивный тестовый)."""
    return Bot(TEST_BOT_TOKEN, session=session)


def message_payload(
    *,
    text: str,
    chat_type: str = "private",
    user_id: int = TEST_USER_ID,
    first_name: str | None = "Иван",
    last_name: str | None = None,
) -> dict[str, Any]:
    """Сообщение Telegram в том виде, в каком оно приходит в обновлении."""
    return {
        "message_id": 10,
        "date": 1700000000,
        "chat": {"id": user_id, "type": chat_type},
        "from": {"id": user_id, "is_bot": False, "first_name": first_name, "last_name": last_name},
        "text": text,
    }


def update_payload(message: dict[str, Any], update_id: int = 1) -> dict[str, Any]:
    """Обновление с одним сообщением."""
    return {"update_id": update_id, "message": message}


def start_update(
    token: str | None,
    *,
    chat_type: str = "private",
    user_id: int = TEST_USER_ID,
    first_name: str | None = "Иван",
    last_name: str | None = None,
    prefix: str = "/start",
) -> dict[str, Any]:
    """Обновление с сообщением `/start <token>` (без аргумента, если токен — `None`)."""
    text = f"{prefix} {token}" if token is not None else prefix
    return update_payload(
        message_payload(
            text=text,
            chat_type=chat_type,
            user_id=user_id,
            first_name=first_name,
            last_name=last_name,
        )
    )


def stub_bot_api(monkeypatch: MonkeyPatch) -> ScriptedSession:
    """Приложение, запущенное с опросом (`create_app` + lifespan), ходит в «Bot API» через
    сценарную сессию, а пауза повтора подключения сокращена до сотой секунды."""
    session = ScriptedSession()
    monkeypatch.setattr(runtime_module, "create_session", lambda: session)
    monkeypatch.setattr(runtime_module, "RECONNECT_DELAY_SECONDS", 0.01)
    return session


async def wait_bot_ready(app: FastAPI, timeout: float = 3.0) -> BotRuntime:
    """Ждёт готовности бота приложения (имя получено, опрос идёт) и возвращает среду
    выполнения; по истечении времени — отказ теста."""
    runtime: BotRuntime = app.state.bot_runtime
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not runtime.ready:
        assert loop.time() < deadline, "бот не стал готовым за отведённое время"
        await asyncio.sleep(0.01)
    return runtime
