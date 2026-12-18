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

    Ошибки конфигурации (недопустимый источник CORS, в `prod` не задан `CORS_ORIGINS`)
    прерывают сборку: сервис не запускается с небезопасными настройками.
    """
    settings = settings if settings is not None else Settings()
    _configure_logging(settings.log_level)
    cors_origins = settings.effective_cors_origins

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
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
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_exception_handler(Exception, unhandled_exception_handler)
    app.include_router(api_router, prefix=API_PREFIX)
    return app


app = create_app()
