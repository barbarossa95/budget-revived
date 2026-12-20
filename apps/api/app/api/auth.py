"""Маршруты аутентификации: вход по данным Telegram, заглушка входа для разработки и
текущий пользователь. Порядок маршрутов задаёт порядок операций в контракте."""

import logging
from collections.abc import Callable, Coroutine
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.routing import Match
from starlette.types import Scope

from app.api.deps import (
    TOO_LARGE_RESPONSE,
    UNAUTHORIZED_TOKEN_RESPONSE,
    CurrentUser,
    current_user_response,
    get_settings,
    settings_of,
)
from app.core.config import Settings
from app.core.db import get_session
from app.core.json_body import StrictJSONRoute
from app.core.security import (
    FALLBACK_NAME,
    InvalidInitDataError,
    RejectionReason,
    create_access_token,
    verify_init_data,
)
from app.models.user import fit_name, upsert_user
from app.schemas.auth import (
    BEARER,
    DevLoginRequest,
    ErrorResponse,
    TelegramLoginRequest,
    TokenResponse,
    UserResponse,
)

logger = logging.getLogger(__name__)

INVALID_INIT_DATA_DETAIL = "Недействительные данные входа Telegram"

UNAUTHORIZED_LOGIN_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_401_UNAUTHORIZED: {"model": ErrorResponse, "description": INVALID_INIT_DATA_DETAIL}
}
# Заглушка входа отвечает 404, пока выключена, — как несуществующий маршрут. Общие описания
# 401 защищённого маршрута и 413 — в `app/api/deps.py`.
NOT_FOUND_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_404_NOT_FOUND: {
        "model": ErrorResponse,
        "description": "Заглушка выключена: включена только при APP_ENV=dev "
        "и DEV_AUTH_ENABLED=true",
    }
}

router = APIRouter(route_class=StrictJSONRoute)


class UserWriteError(Exception):
    """Запись пользователя в базу не удалась; сообщение фиксированное, без причины.

    Причина — ошибка SQLAlchemy с текстом SQL и его параметрами (имя пользователя,
    идентификатор Telegram). В журнал она попадает только именем класса, а клиент
    получает общий 500, как при любом сбое.
    """

    def __init__(self) -> None:
        super().__init__("Не удалось сохранить пользователя")


async def issue_token(
    session: AsyncSession, settings: Settings, *, telegram_id: int, name: str
) -> TokenResponse:
    """Создаёт или обновляет пользователя и выдаёт ему токен доступа.

    `get_session` не фиксирует изменения — это делает маршрут, один раз после записи.
    Ответ собирается из известных значений: `upsert_user` возвращает `id` без повторного
    чтения; имя в ответе — то, что записано, то есть усечённое до ширины колонки.
    `expires_in` равен сроку, которым подписан токен.
    """
    name = fit_name(name)
    try:
        user_id = await upsert_user(session, telegram_id=telegram_id, name=name)
        await session.commit()
    except SQLAlchemyError as error:
        # В журнал — только класс ошибки: сообщение SQLAlchemy содержит текст оператора
        # (а без скрытых параметров — и имя с идентификатором пользователя) и не должно
        # попадать ни в журнал, ни в трейсбек, который сервер пишет необработанному
        # исключению.
        logger.error("Не удалось сохранить пользователя при входе: %s", type(error).__name__)
        raise UserWriteError from None
    token = create_access_token(
        user_id,
        secret=settings.effective_jwt_secret.get_secret_value(),
        expires_seconds=settings.jwt_expires_seconds,
    )
    return TokenResponse(
        access_token=token,
        token_type=BEARER,
        expires_in=settings.jwt_expires_seconds,
        user=UserResponse(id=user_id, name=name, telegram_id=telegram_id),
    )


@router.post(
    "/auth/telegram",
    summary="Вход по данным Telegram",
    response_model=TokenResponse,
    responses={**UNAUTHORIZED_LOGIN_RESPONSE, **TOO_LARGE_RESPONSE},
)
async def post_auth_telegram(
    payload: TelegramLoginRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> TokenResponse:
    """Проверяет подпись и свежесть `initData` Mini App, создаёт или обновляет пользователя
    и выдаёт токен доступа.

    Любой отказ — один и тот же 401: причина (код) пишется в журнал и не раскрывается
    клиенту. Без токена бота вход закрыт (fail closed).
    """
    bot_token = (
        settings.telegram_bot_token.get_secret_value()
        if settings.telegram_bot_token is not None
        else None
    )
    try:
        telegram_user = verify_init_data(
            payload.init_data,
            bot_token=bot_token,
            max_age_seconds=settings.telegram_init_data_max_age_seconds,
        )
    except InvalidInitDataError as error:
        # В журнал — только код причины: никогда сами данные, их поля или `hash`.
        if error.code == RejectionReason.NOT_CONFIGURED:
            logger.error("Вход через Telegram отклонён: TELEGRAM_BOT_TOKEN не задан")
        else:
            logger.info("Данные входа Telegram отклонены: %s", error.code)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail=INVALID_INIT_DATA_DETAIL
        ) from None
    return await issue_token(
        session, settings, telegram_id=telegram_user.id, name=telegram_user.display_name
    )


def dev_stub_enabled(settings: Settings) -> bool:
    """Заглушка включена только при `APP_ENV=dev` и `DEV_AUTH_ENABLED=true`."""
    return settings.app_env == "dev" and settings.dev_auth_enabled


class DevStubRoute(StrictJSONRoute):
    """Маршрут заглушки входа: пока она выключена, ведёт себя как несуществующий.

    Зависимость-«ворота» не годится: FastAPI разбирает тело раньше зависимостей и на
    тело, не являющееся JSON, отвечал бы 422 — выключенная заглушка отличалась бы от
    несуществующего маршрута. Маршрут регистрируется всегда, поэтому контракт не зависит
    от настроек; заглушка включена только при `APP_ENV=dev` и `DEV_AUTH_ENABLED=true`.
    Тело включённой заглушки разбирается строго, как у всех маршрутов (`StrictJSONRoute`).

    Выключенная заглушка не совпадает с запросом даже частично (`matches`): при частичном
    совпадении (путь есть, метод чужой) Starlette отвечает 405 с заголовком `Allow`, и по
    такому ответу её можно было бы отличить от несуществующего маршрута.
    """

    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        if (
            scope["type"] == "http"
            and self.methods is not None
            and scope["method"] not in self.methods
            and "app" in scope
            and not dev_stub_enabled(settings_of(scope))
        ):
            return Match.NONE, {}
        return super().matches(scope)

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle_login = super().get_route_handler()

        async def handle_unless_disabled(request: Request) -> Response:
            if not dev_stub_enabled(get_settings(request)):
                # Тот же ответ, что у несуществующего маршрута; тело не читается.
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Not Found") from None
            return await handle_login(request)

        return handle_unless_disabled


# Класс маршрута — настройка маршрутизатора, поэтому заглушка живёт в своём, который
# включается в общий на нужном месте (между входом по Telegram и `/api/me`).
dev_stub_router = APIRouter(route_class=DevStubRoute)


@dev_stub_router.post(
    "/auth/dev",
    summary="Вход для разработки (только при APP_ENV=dev и DEV_AUTH_ENABLED=true)",
    description=(
        "Заглушка входа без Telegram для локальной разработки: создаёт или обновляет "
        "пользователя с заданным `telegram_id` и выдаёт токен доступа — в той же форме, "
        "что и `POST /api/auth/telegram`. Отвечает 404, пока одновременно не заданы "
        "`APP_ENV=dev` и `DEV_AUTH_ENABLED=true`."
    ),
    response_model=TokenResponse,
    responses={**NOT_FOUND_RESPONSE, **TOO_LARGE_RESPONSE},
)
async def post_auth_dev(
    payload: DevLoginRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> TokenResponse:
    """Создаёт или обновляет пользователя и выдаёт токен доступа; без `name` —
    «Пользователь <telegram_id>»."""
    name = payload.name if payload.name is not None else f"{FALLBACK_NAME} {payload.telegram_id}"
    return await issue_token(session, settings, telegram_id=payload.telegram_id, name=name)


router.include_router(dev_stub_router)


@router.get(
    "/me",
    summary="Текущий пользователь",
    response_model=UserResponse,
    responses=UNAUTHORIZED_TOKEN_RESPONSE,
)
async def get_me(user: CurrentUser) -> UserResponse:
    """Возвращает пользователя, которому выдан токен из заголовка `Authorization: Bearer`."""
    return current_user_response(user)
