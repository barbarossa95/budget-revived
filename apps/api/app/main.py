"""Фабрика приложения FastAPI."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app import __version__
from app.api.router import API_PREFIX, api_router
from app.core.config import Settings
from app.core.db import Database, restrict_created_files
from app.core.errors import describe_exception
from app.core.openapi import generate_operation_id
from app.core.request_limits import BodySizeLimitMiddleware

APP_TITLE = "Budgen Revived API"
APP_LOGGER_NAME = "app"
LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"
INTERNAL_SERVER_ERROR_DETAIL = "Internal Server Error"


def _configure_logging(level: str) -> None:
    """Настраивает логгер приложения.

    Настройка выполняется при сборке приложения, а не в точке входа, чтобы
    действовать и в рабочих процессах uvicorn, которые импортируют `app.main`.
    """
    app_logger = logging.getLogger(APP_LOGGER_NAME)
    app_logger.setLevel(level)
    if not app_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter(LOG_FORMAT))
        app_logger.addHandler(handler)


logger = logging.getLogger(__name__)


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
        try:
            yield
        finally:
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
    app.add_exception_handler(Exception, unhandled_exception_handler)
    # Настройки, с которыми собрано приложение, — для зависимостей запроса (`get_settings`).
    app.state.settings = settings
    app.include_router(api_router, prefix=API_PREFIX)
    return app


app = create_app()
