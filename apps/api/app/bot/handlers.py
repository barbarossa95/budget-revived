"""Обработчик `/start`: подтверждает запрос на вход аккаунтом отправителя.

Логика подтверждения — функция модели (`approve_login_request`), её проверяют на базе
отдельно; обработчик только разбирает сообщение, вызывает её и выбирает текст ответа.
Обработчик не пропускает исключения наружу: пойманное `_process_update` aiogram исключение
пишется в журнал с трейсбеком и сообщением исключения, а в сообщении может оказаться
значение поля обновления. Поэтому любая ошибка обработчика — одна строка журнала с классом
исключения и текст «Не удалось выполнить вход. Попробуйте позже.».
"""

import logging
import re

from aiogram import Router
from aiogram.filters import CommandStart
from aiogram.filters.command import CommandObject
from aiogram.types import Message
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.security import FALLBACK_NAME, MAX_TELEGRAM_ID
from app.core.tokens import TOKEN_PATTERN
from app.models.base import utc_now
from app.models.telegram_login_request import ApproveOutcome, approve_login_request

logger = logging.getLogger(__name__)

LOGIN_APPROVED_TEXT = (
    "Вы вошли в Budgen Revived. Вернитесь в браузер — вход завершится автоматически."
)
START_WITHOUT_TOKEN_TEXT = (
    "Чтобы войти в Budgen Revived, откройте приложение в браузере и нажмите «Войти через Telegram»."  # noqa: S105 — текст ответа, не секрет
)
# Один текст для всех причин отказа — токен неизвестен, истёк, использован, подтверждён
# другим аккаунтом или непригоден по форме: по ответу нельзя узнать, существует ли запрос.
TOKEN_UNSUITABLE_TEXT = (
    "Ссылка для входа недействительна или устарела. Вернитесь в браузер и начните вход заново."  # noqa: S105 — текст ответа, не секрет
)
LOGIN_FAILED_TEXT = "Не удалось выполнить вход. Попробуйте позже."

_TOKEN = re.compile(TOKEN_PATTERN)


def display_name(user_id: int, first_name: str | None, last_name: str | None) -> str:
    """Имя отправителя: имя и фамилия без краевых пробелов через пробел, пустые части
    отбрасываются; без обеих частей — «Пользователь <id>». До ширины колонки имя усекает
    `approve_login_request`."""
    parts = [part.strip() for part in (first_name, last_name) if part]
    return " ".join(part for part in parts if part) or f"{FALLBACK_NAME} {user_id}"


async def reply(message: Message, text: str) -> None:
    """Отвечает в чат; ошибка отправки журналируется классом исключения и не выпускает
    исключение из обработчика.

    После успешной фиксации подтверждения ошибка отправки ничего не отменяет: браузер всё
    равно получит токен доступа.
    """
    try:
        await message.answer(text)
    except Exception as error:
        logger.error("Не удалось отправить ответ бота: %s", type(error).__name__)


async def confirm_login(
    message: Message,
    command: CommandObject,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """`/start <login_token>` в личном чате подтверждает ожидающий запрос аккаунтом
    отправителя (`session_factory` внедряется диспетчером по имени аргумента).

    Формат токена проверяется до обращения к базе; подтверждение идемпотентно — повторная
    доставка обновления и повторное нажатие «Начать» дают тот же текст успеха.
    """
    # Только личный чат и только с отправителем: в группе `/start` боту не адресована,
    # а подтвердить запрос может лишь тот, кто его нажал.
    sender = message.from_user
    if message.chat.type != "private" or sender is None:
        return
    token = (command.args or "").strip()
    if not token:
        await reply(message, START_WITHOUT_TOKEN_TEXT)
        return
    if not _TOKEN.fullmatch(token) or not 0 < sender.id <= MAX_TELEGRAM_ID:
        await reply(message, TOKEN_UNSUITABLE_TEXT)
        return
    try:
        async with session_factory() as session:
            outcome = await approve_login_request(
                session,
                token=token,
                telegram_id=sender.id,
                name=display_name(sender.id, sender.first_name, sender.last_name),
                now=utc_now(),
            )
    except SQLAlchemyError as error:
        # В журнал — только класс ошибки: сообщение SQLAlchemy содержит текст оператора,
        # а без скрытых параметров — имя и идентификатор пользователя.
        logger.error("Не удалось подтвердить вход: ошибка базы — %s", type(error).__name__)
        await reply(message, LOGIN_FAILED_TEXT)
        return
    except Exception as error:
        # Иная ошибка обработчика — тот же текст и тоже только класс: исключение не покидает
        # обработчик, иначе aiogram запишет трейсбек с сообщением исключения.
        logger.error("Не удалось подтвердить вход: %s", type(error).__name__)
        await reply(message, LOGIN_FAILED_TEXT)
        return
    approved = outcome in (ApproveOutcome.APPROVED, ApproveOutcome.REPEATED)
    await reply(message, LOGIN_APPROVED_TEXT if approved else TOKEN_UNSUITABLE_TEXT)


def build_router() -> Router:
    """Новый маршрутизатор с обработчиком `/start`.

    `CommandStart(ignore_mention=True)`: команда с упоминанием (`/start@бот …`) иначе
    заставляет фильтр сверять упоминание с `bot.usernames()` — сетевым вызовом `getMe`.
    В личном чате упоминают только самого бота, а прочие чаты обработчик не рассматривает.
    Маршрутизатор подключается ровно к одному диспетчеру, поэтому среда выполнения собирает
    свой на каждый запуск.
    """
    router = Router()
    router.message.register(confirm_login, CommandStart(ignore_mention=True))
    return router
