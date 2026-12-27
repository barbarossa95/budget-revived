"""Среда выполнения бота: `Bot` и `Dispatcher`, задача подключения и опроса сообщений,
готовность входа и остановка.

Готовность (`ready`) — состояние памяти: имя бота получено и задача опроса жива. Маршрут
входа читает только его и не обращается к Bot API: иначе при недоступном Bot API каждый
запрос входа ждал бы ответа `getMe` до таймаута сессии (60 секунд), а после остановки опроса
кэшированное имя продолжало бы отдавать ссылки, по которым бот не отвечает.

Запуск сервиса не зависит от доступности Bot API: `start()` собирает объекты и запускает
задачу, а вся работа с сетью идёт в ней — с повторами при сетевых ошибках и одной записью
журнала при иных.
"""

import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress

from aiogram import Bot, Dispatcher
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.client.session.base import BaseSession
from aiogram.exceptions import TelegramNetworkError
from starlette.datastructures import State

from app.bot.handlers import build_router
from app.core.config import Settings
from app.core.db import Database

logger = logging.getLogger(__name__)

# Пауза перед повтором подключения после сетевой ошибки.
RECONNECT_DELAY_SECONDS = 5.0
# Сколько aiogram ждёт обработчиков при остановке опроса.
TASKS_SHUTDOWN_TIMEOUT_SECONDS = 5.0
# Сколько остановка сервиса ждёт завершения задачи опроса.
STOP_TIMEOUT_SECONDS = 10.0


def create_session() -> BaseSession:
    """Сессия Bot API по умолчанию: aiohttp. Токен бота aiogram сам вычёркивает из текста
    сетевых ошибок и поднимает их `from None` — в журнале и трейсбеке токена нет."""
    return AiohttpSession()


class BotRuntime:
    """Бот, диспетчер и задача опроса одного запущенного приложения."""

    def __init__(
        self,
        settings: Settings,
        database: Database,
        *,
        session_factory: Callable[[], BaseSession] | None = None,
        reconnect_delay: float | None = None,
    ) -> None:
        self._settings = settings
        self._database = database
        self._session_factory = session_factory if session_factory is not None else create_session
        # Имя модуля, а не значение по умолчанию аргумента: тесты подменяют паузу.
        self._reconnect_delay = (
            RECONNECT_DELAY_SECONDS if reconnect_delay is None else reconnect_delay
        )
        self._bot: Bot | None = None
        self._dispatcher: Dispatcher | None = None
        self._task: asyncio.Task[None] | None = None
        self._username: str | None = None
        self._polling = False

    @property
    def ready(self) -> bool:
        """Бот принимает сообщения: имя получено, опрос идёт."""
        return self._username is not None and self._polling

    @property
    def username(self) -> str | None:
        """Имя бота для ссылки входа; `None`, пока не получено или опрос не идёт."""
        return self._username

    def start(self) -> None:
        """Собирает бота и диспетчер и запускает задачу — не ждёт Bot API.

        Фабрика сессий базы попадает в обработчик данными диспетчера: aiogram внедряет их
        по имени аргумента обработчика (`session_factory`).
        """
        if self._task is not None:
            raise RuntimeError("Среда выполнения бота уже запущена")
        token = self._settings.telegram_bot_token
        if token is None:
            # Недостижимо после `validate_for_startup()`: опрос без токена бота не запускается.
            raise RuntimeError("Опрос сообщений бота включён без TELEGRAM_BOT_TOKEN")
        bot = Bot(token.get_secret_value(), session=self._session_factory())
        dispatcher = Dispatcher()
        dispatcher["session_factory"] = self._database.session_factory
        dispatcher.include_router(build_router())
        self._bot, self._dispatcher = bot, dispatcher
        self._task = asyncio.create_task(self._run(bot, dispatcher), name="bot-polling")

    def _reset(self) -> None:
        self._polling = False
        self._username = None

    async def _run(self, bot: Bot, dispatcher: Dispatcher) -> None:
        """Подключение и опрос. Сетевая ошибка на любом шаге — повтор через паузу; иная
        ошибка (401 — непригодный токен бота, исключение опроса) — одна запись журнала с
        классом исключения и выход: сервис продолжает работать, вход отвечает 503."""
        while True:
            try:
                # Без `drop_pending_updates`: нажатие «Начать» за время простоя сервиса
                # не теряется — обновление обрабатывается после подключения.
                await bot.delete_webhook()
                self._username = (await bot.me()).username
            except TelegramNetworkError as error:
                logger.error(
                    "Bot API недоступен, опрос сообщений повторится через %s секунд: %s",
                    self._reconnect_delay,
                    type(error).__name__,
                )
                self._reset()
                await asyncio.sleep(self._reconnect_delay)
                continue
            except Exception as error:
                logger.error("Опрос сообщений бота не запущен: %s", type(error).__name__)
                self._reset()
                return
            self._polling = True
            logger.info("Бот @%s принимает сообщения", self._username)
            try:
                # Сигналы принадлежат uvicorn; ошибки `getUpdates` aiogram повторяет сам.
                await dispatcher.start_polling(
                    bot,
                    handle_signals=False,
                    tasks_shutdown_timeout=TASKS_SHUTDOWN_TIMEOUT_SECONDS,
                )
                # Опрос остановлен вызовом `stop_polling()` — новый круг не нужен.
                return
            except TelegramNetworkError as error:
                logger.error(
                    "Опрос сообщений бота прерван сетевой ошибкой (%s), подключение повторится",
                    type(error).__name__,
                )
                await asyncio.sleep(self._reconnect_delay)
            except Exception as error:
                logger.error("Опрос сообщений бота остановлен: %s", type(error).__name__)
                return
            finally:
                self._reset()

    async def stop(self) -> None:
        """Останавливает опрос и закрывает сессию бота; не зависит от того, успел ли опрос
        подключиться, и не бросает исключений.

        `stop_polling()` до начала опроса бросает `RuntimeError` — задача завершилась раньше
        (например, на 401) или ещё подключается; это не ошибка остановки. Отмена задачи —
        последний рубеж: она завершает цикл повторов, а у отменённой задачи `start_polling`
        внутренняя задача опроса осталась бы жить, поэтому отменяем только после
        `stop_polling()`.
        """
        bot, dispatcher, task = self._bot, self._dispatcher, self._task
        self._bot = self._dispatcher = self._task = None
        if dispatcher is not None:
            with suppress(RuntimeError):
                await dispatcher.stop_polling()
        if task is not None:
            task.cancel()
            await asyncio.wait({task}, timeout=STOP_TIMEOUT_SECONDS)
        if bot is not None:
            # `start_polling` закрывает сессию сам; здесь — когда опрос так и не начался.
            with suppress(Exception):
                await bot.session.close()
        self._reset()


def bot_runtime_of(state: State) -> BotRuntime | None:
    """Среда выполнения бота приложения или `None`, если опрос выключен."""
    runtime: BotRuntime | None = getattr(state, "bot_runtime", None)
    return runtime
