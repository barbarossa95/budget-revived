"""Маршруты аутентификации: вход по данным Telegram, заглушка входа для разработки и
текущий пользователь. Порядок маршрутов задаёт порядок операций в контракте."""

import logging
from collections.abc import Callable, Coroutine
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import UNAUTHORIZED_DETAIL, get_current_user, get_settings
from app.core.config import Settings
from app.core.db import get_session
from app.core.request_limits import REQUEST_TOO_LARGE_DETAIL
from app.core.security import (
    FALLBACK_NAME,
    InvalidInitDataError,
    RejectionReason,
    create_access_token,
    verify_init_data,
)
from app.models.user import User, upsert_user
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

UNAUTHORIZED_TOKEN_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_401_UNAUTHORIZED: {"model": ErrorResponse, "description": UNAUTHORIZED_DETAIL}
}
UNAUTHORIZED_LOGIN_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_401_UNAUTHORIZED: {"model": ErrorResponse, "description": INVALID_INIT_DATA_DETAIL}
}
# Лимит тела (64 КиБ) действует на все маршруты; для входа он описан явно.
TOO_LARGE_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_413_CONTENT_TOO_LARGE: {
        "model": ErrorResponse,
        "description": REQUEST_TOO_LARGE_DETAIL,
    }
}
# Заглушка входа отвечает 404, пока выключена, — как несуществующий маршрут.
NOT_FOUND_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_404_NOT_FOUND: {
        "model": ErrorResponse,
        "description": "Заглушка выключена: включена только при APP_ENV=dev "
        "и DEV_AUTH_ENABLED=true",
    }
}

router = APIRouter()


def current_user_response(user: User) -> UserResponse:
    """Пользователь в теле ответа."""
    return UserResponse(id=user.id, name=user.name, telegram_id=user.telegram_id)


async def issue_token(
    session: AsyncSession, settings: Settings, *, telegram_id: int, name: str
) -> TokenResponse:
    """Создаёт или обновляет пользователя и выдаёт ему токен доступа.

    `get_session` не фиксирует изменения — это делает маршрут, один раз после записи.
    Ответ собирается из известных значений: `upsert_user` возвращает `id` без повторного
    чтения. `expires_in` равен сроку, которым подписан токен.
    """
    user_id = await upsert_user(session, telegram_id=telegram_id, name=name)
    await session.commit()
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


class DevStubRoute(APIRoute):
    """Маршрут заглушки входа: пока она выключена, отвечает 404 до чтения тела.

    Зависимость-«ворота» не годится: FastAPI разбирает тело раньше зависимостей и на
    тело, не являющееся JSON, отвечал бы 422 — выключенная заглушка отличалась бы от
    несуществующего маршрута. Маршрут регистрируется всегда, поэтому контракт не зависит
    от настроек; заглушка включена только при `APP_ENV=dev` и `DEV_AUTH_ENABLED=true`.
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle_login = super().get_route_handler()

        async def handle_unless_disabled(request: Request) -> Response:
            settings = get_settings(request)
            if not (settings.app_env == "dev" and settings.dev_auth_enabled):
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
async def get_me(user: Annotated[User, Depends(get_current_user)]) -> UserResponse:
    """Возвращает пользователя, которому выдан токен из заголовка `Authorization: Bearer`."""
    return current_user_response(user)
