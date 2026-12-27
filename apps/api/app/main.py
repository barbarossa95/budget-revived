"""Фабрика приложения FastAPI."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import cast

from fastapi import FastAPI, Request, status
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app import __version__
from app.api.router import API_PREFIX, api_router
from app.bot.runtime import BotRuntime
from app.core.config import Settings
from app.core.db import Database, restrict_created_files
from app.core.errors import describe_exception
from app.core.openapi import generate_operation_id
from app.core.request_limits import BodySizeLimitMiddleware

APP_TITLE = "Budgen Revived API"
APP_LOGGER_NAME = "app"
# Драйвер базы данных: его журнал ограничивается предупреждениями (см. `_configure_logging`).
SQLITE_DRIVER_LOGGER_NAME = "aiosqlite"
# Журнал фреймворка бота: на INFO он пишет каждое обновление, на DEBUG — адреса запросов.
AIoGRAM_LOGGER_NAME = "aiogram"
LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"
INTERNAL_SERVER_ERROR_DETAIL = "Internal Server Error"
# U+FFFD: символ, которым заменяется то, что не кодируется в UTF-8.
UNENCODABLE_CHARACTER_REPLACEMENT = "\ufffd"


def _configure_logging(level: str) -> None:
    """Настраивает логгер приложения и ограничивает журнал драйвера базы данных.

    Настройка выполняется при сборке приложения, а не в точке входа, чтобы
    действовать и в рабочих процессах uvicorn, которые импортируют `app.main`.
    """
    app_logger = logging.getLogger(APP_LOGGER_NAME)
    app_logger.setLevel(level)
    if not app_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter(LOG_FORMAT))
        app_logger.addHandler(handler)
    # `aiosqlite` на уровне DEBUG пишет каждый выполняемый оператор вместе с параметрами
    # (`executing functools.partial(cursor.execute, sql, parameters)`) — в обход
    # `hide_parameters` движка (`app/core/db.py`): в параметрах оказываются хеш токена
    # приглашения, имена пользователей и идентификаторы Telegram. Уровень драйвера задан
    # явно, поэтому записи не появляются ни при `LOG_LEVEL=DEBUG`, ни при DEBUG
    # корневого журнала.
    logging.getLogger(SQLITE_DRIVER_LOGGER_NAME).setLevel(logging.WARNING)
    # aiogram на уровне INFO пишет каждое обработанное обновление и имя бота, на DEBUG —
    # запросы к Bot API. Остаются предупреждения и ошибки (неудачные попытки опроса,
    # трейсбеки исключений обработчиков): токена бота в них нет — aiogram вычёркивает его
    # из ошибок сети, а обработчик `/start` не пропускает исключения наружу. Обработчик и
    # формат — те же, что у журнала приложения.
    aiogram_logger = logging.getLogger(AIoGRAM_LOGGER_NAME)
    configured = logging.getLevelName(level)
    aiogram_logger.setLevel(
        max(logging.WARNING, configured) if isinstance(configured, int) else logging.WARNING
    )
    if not aiogram_logger.handlers:
        aiogram_logger.addHandler(app_logger.handlers[0])


logger = logging.getLogger(__name__)


def encodable(value: object) -> object:
    """Копия значения, в которой символы, не кодируемые в UTF-8, заменены на U+FFFD.

    Не кодируются только одиночные суррогаты (`"\\ud800"` в JSON). Словари и
    последовательности обходятся рекурсивно: эхо ввода в ошибке валидации может быть
    всем телом запроса.
    """
    if isinstance(value, str):
        return "".join(
            UNENCODABLE_CHARACTER_REPLACEMENT if "\ud800" <= character <= "\udfff" else character
            for character in value
        )
    if isinstance(value, dict):
        return {key: encodable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [encodable(item) for item in value]
    return value


async def request_validation_handler(request: Request, exception: Exception) -> JSONResponse:
    """Стандартный 422 FastAPI: `{"detail": [...]}` с ошибками валидации.

    Стандартный обработчик выводит JSON, не экранируя не-ASCII, и поэтому не может
    вывести одинокий суррогат из эха ввода: ответ не кодируется в UTF-8, и запрос
    получал бы 500 вместо 422. В таком случае не кодируемые символы эха заменяются
    на U+FFFD; во всех остальных случаях обработчик остаётся штатным.
    """
    # Обработчик зарегистрирован только для `RequestValidationError`; сигнатура — как у
    # остальных обработчиков Starlette (исключение базовым классом).
    validation = cast("RequestValidationError", exception)
    try:
        return await request_validation_exception_handler(request, validation)
    except UnicodeEncodeError:
        errors = [encodable(error) for error in validation.errors()]
        return await request_validation_exception_handler(request, RequestValidationError(errors))


async def unhandled_exception_handler(request: Request, exception: Exception) -> JSONResponse:
    """Любое необработанное исключение — JSON `{"detail": "Internal Server Error"}`.

    Форма та же, что у ошибок FastAPI; внутренние сведения остаются в журнале
    (полный трейсбек дополнительно пишет ASGI-сервер).
    """
    logger.error(
        "Необработанное исключение при обработке %s %s: %s",
        request.method,
        request.url.path,
        describe_exception(exception),
    )
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": INTERNAL_SERVER_ERROR_DETAIL},
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    """Собирает приложение с заданными настройками (по умолчанию — из окружения).

    Сборка не проверяет, пригодны ли настройки для запуска сервиса: приложение
    собирают и без запуска (экспорт и проверка контракта). Настройки, с которыми
    сервис не должен работать (в `prod` не задан `CORS_ORIGINS`, `JWT_SECRET` или
    `TELEGRAM_BOT_TOKEN`), отвергаются при старте — в lifespan.
    """
    settings = settings if settings is not None else Settings()
    _configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        try:
            settings.validate_for_startup()
        except ValueError as error:
            # Сервер сообщил бы только о неудачном старте и напечатал бы трейсбек;
            # причина должна быть видна отдельной строкой.
            logger.error("Запуск остановлен: %s", error)
            raise
        if settings.jwt_secret is None:
            # Вне `prod` это разрешено, но токены подписываются открытым ключом
            # разработки — молчать об этом нельзя.
            logger.warning(
                "JWT_SECRET не задан: токены доступа подписываются открытым ключом разработки. "
                "Задайте JWT_SECRET (например, openssl rand -hex 32) везде, "
                "кроме локальной разработки."
            )
        restrict_created_files()
        database = Database(settings.database_url)
        app.state.database = database
        bot_runtime: BotRuntime | None = None
        try:
            if settings.telegram_bot_updates == "polling":
                # Опрос сообщений бота идёт задачей внутри процесса приложения; старт не
                # ждёт Bot API, поэтому готовность сервиса от Telegram не зависит.
                bot_runtime = BotRuntime(settings, database)
                app.state.bot_runtime = bot_runtime
                bot_runtime.start()
            yield
        finally:
            # Сначала бот — его обработчики пишут в базу, — затем движок базы.
            if bot_runtime is not None:
                await bot_runtime.stop()
            await database.dispose()

    docs_enabled = settings.app_env != "prod"
    app = FastAPI(
        title=APP_TITLE,
        version=__version__,
        lifespan=lifespan,
        docs_url=f"{API_PREFIX}/docs" if docs_enabled else None,
        redoc_url=f"{API_PREFIX}/redoc" if docs_enabled else None,
        openapi_url=f"{API_PREFIX}/openapi.json" if docs_enabled else None,
        generate_unique_id_function=generate_operation_id,
        # Телеметрия не настраивается по переменным окружения (`FASTAPI_OTEL_AUTO_CONFIGURE`):
        # экспорт настраивается только явно.
        telemetry={"auto_configure": False},
        # Лимит тела задаёт собственный middleware ниже; встроенный `max_body_size`
        # не используется (см. `BodySizeLimitMiddleware`).
    )
    # `add_middleware` ставит middleware внешним: добавленный первым остаётся внутренним.
    # Лимит тела добавляется раньше CORS, чтобы CORS остался внешним и ответ 413
    # получал заголовки CORS.
    app.add_middleware(BodySizeLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.effective_cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_exception_handler(RequestValidationError, request_validation_handler)
    app.add_exception_handler(Exception, unhandled_exception_handler)
    # Настройки, с которыми собрано приложение, — для зависимостей запроса (`get_settings`).
    app.state.settings = settings
    app.include_router(api_router, prefix=API_PREFIX)
    return app


app = create_app()
