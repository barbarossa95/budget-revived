"""Маршруты аутентификации: запрос на вход через Telegram и получение по нему токена
доступа, заглушка входа для разработки и текущий пользователь. Порядок маршрутов задаёт
порядок операций в контракте."""

import logging
from collections.abc import Callable, Coroutine
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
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
from app.bot.runtime import bot_runtime_of
from app.core.config import Settings
from app.core.db import get_session
from app.core.json_body import StrictJSONRoute
from app.core.security import FALLBACK_NAME, create_access_token
from app.core.tokens import generate_token
from app.models.base import utc_now
from app.models.telegram_login_request import (
    Issued,
    Pending,
    consume_login_request,
    create_login_request,
    delete_expired_login_requests,
)
from app.models.user import fit_name, upsert_user
from app.schemas.auth import (
    BEARER,
    DevLoginRequest,
    ErrorResponse,
    LoginPendingResponse,
    LoginPollRequest,
    LoginRequestResponse,
    TokenResponse,
    UserResponse,
)

logger = logging.getLogger(__name__)

# Тексты отказов входа — они же описания ответов в контракте.
LOGIN_UNAVAILABLE_DETAIL = "Вход через Telegram недоступен"
LOGIN_REQUEST_GONE_DETAIL = "Запрос на вход истёк или неизвестен"

LOGIN_UNAVAILABLE_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_503_SERVICE_UNAVAILABLE: {
        "model": ErrorResponse,
        "description": LOGIN_UNAVAILABLE_DETAIL,
    }
}
LOGIN_REQUEST_GONE_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_410_GONE: {"model": ErrorResponse, "description": LOGIN_REQUEST_GONE_DETAIL}
}
LOGIN_PENDING_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_202_ACCEPTED: {
        "model": LoginPendingResponse,
        "description": "Запрос на вход ожидает подтверждения в Telegram",
    }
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

# Глубокая ссылка бота: параметр `start` — до 64 символов base64url, токен запроса — 43.
TELEGRAM_LINK = "https://t.me/{username}?start={token}"

CREATE_LOGIN_DESCRIPTION = (
    "Создаёт запрос на вход через Telegram и возвращает его токен, секрет, глубокую ссылку "
    "бота и срок действия. Тела запроса нет.\n\n"
    "Ссылку открывают в браузере: в Telegram нажимают «Начать», и бот привязывает запрос "
    "к аккаунту отправителя. Затем токен доступа получают вызовом "
    "`POST /api/auth/telegram/poll` с токеном и секретом. Открытые значения показываются "
    "только в этом ответе — в базе хранятся их дайджесты.\n\n"
    "Отвечает 503, пока бот не принимает сообщения: токен бота не задан, опрос сообщений "
    "выключен или не идёт."
)
POLL_DESCRIPTION = (
    "Отдаёт токен доступа по подтверждённому запросу на вход — один раз.\n\n"
    "Пока запрос ожидает подтверждения в Telegram, отвечает 202 с "
    '`{"status": "pending"}`; после подтверждения — 200 с токеном доступа. Один и тот же '
    "410 — для неизвестного токена, неверного секрета, истёкшего срока и повторного "
    "использования."
)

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
    summary="Запрос на вход через Telegram",
    description=CREATE_LOGIN_DESCRIPTION,
    response_model=LoginRequestResponse,
    responses={**LOGIN_UNAVAILABLE_RESPONSE, **TOO_LARGE_RESPONSE},
)
async def post_auth_telegram(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> LoginRequestResponse:
    """Создаёт запрос на вход и отвечает ссылкой бота.

    Готовность бота читается из памяти среды выполнения — без обращения к Bot API: иначе
    при недоступном Telegram запрос входа ждал бы ответа до таймаута сессии. Тела нет:
    контекст запроса (браузер, время) нужен был бы для экрана подтверждения, а его нет.
    """
    runtime = bot_runtime_of(request.app.state)
    if runtime is None or not runtime.ready:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=LOGIN_UNAVAILABLE_DETAIL)
    username = runtime.username
    if username is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=LOGIN_UNAVAILABLE_DETAIL)
    now = utc_now()
    # Очистка истёкших запросов — при создании нового, без отдельного таймера.
    await delete_expired_login_requests(session, now=now)
    token, secret = generate_token(), generate_token()
    create_login_request(
        session,
        token=token,
        secret=secret,
        now=now,
        expires_seconds=settings.telegram_login_request_ttl_seconds,
    )
    await session.commit()
    return LoginRequestResponse(
        login_token=token,
        secret=secret,
        deep_link=TELEGRAM_LINK.format(username=username, token=token),
        expires_in=settings.telegram_login_request_ttl_seconds,
    )


@router.post(
    "/auth/telegram/poll",
    summary="Получение токена доступа по запросу на вход",
    description=POLL_DESCRIPTION,
    response_model=TokenResponse,
    responses={**LOGIN_PENDING_RESPONSE, **LOGIN_REQUEST_GONE_RESPONSE, **TOO_LARGE_RESPONSE},
)
async def post_auth_telegram_poll(
    payload: LoginPollRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> TokenResponse | Response:
    """Отдаёт токен доступа по подтверждённому запросу — однократно.

    Потребление запроса и создание пользователя фиксируются одним `commit` внутри
    `issue_token`; сбой базы откатывает оба, и запрос остаётся подтверждённым. Все причины
    отказа — неизвестный токен, неверный секрет, истёкший срок, повторное использование —
    дают один и тот же 410, не раскрывая причину.
    """
    outcome = await consume_login_request(
        session, token=payload.login_token, secret=payload.secret, now=utc_now()
    )
    if isinstance(outcome, Pending):
        return JSONResponse(
            status_code=status.HTTP_202_ACCEPTED, content=LoginPendingResponse().model_dump()
        )
    if not isinstance(outcome, Issued):
        raise HTTPException(status.HTTP_410_GONE, detail=LOGIN_REQUEST_GONE_DETAIL)
    return await issue_token(session, settings, telegram_id=outcome.telegram_id, name=outcome.name)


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
# включается в общий на нужном месте (между получением токена по запросу и `/api/me`).
dev_stub_router = APIRouter(route_class=DevStubRoute)


@dev_stub_router.post(
    "/auth/dev",
    summary="Вход для разработки (только при APP_ENV=dev и DEV_AUTH_ENABLED=true)",
    description=(
        "Заглушка входа без Telegram для локальной разработки: создаёт или обновляет "
        "пользователя с заданным `telegram_id` и выдаёт токен доступа — в той же форме, "
        "что и успешный ответ `POST /api/auth/telegram/poll`. Отвечает 404, пока "
        "одновременно не заданы `APP_ENV=dev` и `DEV_AUTH_ENABLED=true`."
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
