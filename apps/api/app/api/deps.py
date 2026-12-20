"""Зависимости запроса: доступ к настройкам приложения, текущий пользователь, проверки
доступа к счёту и общие описания ответов, которые переиспользуют защищённые маршруты."""

import logging
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import Scope

from app.core.config import Settings
from app.core.db import get_session
from app.core.request_limits import REQUEST_TOO_LARGE_DETAIL
from app.core.security import InvalidTokenError, decode_access_token
from app.models.account import Account, find_visible_account, is_owned_by
from app.models.user import User
from app.schemas.auth import ErrorResponse, UserResponse

logger = logging.getLogger(__name__)

UNAUTHORIZED_DETAIL = "Недействительный или просроченный токен"

# Описания ответов, общие для маршрутов. Защищённый маршрут документирует 401 этой же
# моделью и с тем же текстом; маршрут с телом — 413: лимит тела (решение 10 из design.md)
# действует на все запросы, а для маршрутов входа он описан явно.
UNAUTHORIZED_TOKEN_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_401_UNAUTHORIZED: {"model": ErrorResponse, "description": UNAUTHORIZED_DETAIL}
}
TOO_LARGE_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_413_CONTENT_TOO_LARGE: {
        "model": ErrorResponse,
        "description": REQUEST_TOO_LARGE_DETAIL,
    }
}

# `auto_error=False`: без заголовка и при чужой схеме зависимость получает `None` и
# отвечает единым 401, а не двумя разными ответами («Not authenticated» и 403).
bearer_scheme = HTTPBearer(auto_error=False, bearerFormat="JWT")


def unauthorized() -> HTTPException:
    """Единый ответ 401 для любого отказа в токене: не выдаёт, на каком шаге отказано.

    Создаётся при каждом отказе, а не один раз: у уже поднимавшегося экземпляра остаются
    ссылки на трейсбек и кадры прошлого отказа (`__traceback__`, `__context__`) — вместе
    с локальными переменными тех запросов. Заголовок `WWW-Authenticate: Bearer` обязателен
    для защищённого ресурса (RFC 6750).
    """
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=UNAUTHORIZED_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )


def settings_of(scope: Scope) -> Settings:
    """Настройки, с которыми собрано приложение, — по ASGI-области запроса.

    Для объектов, у которых есть только область (например, класс маршрута), а не `Request`.
    """
    settings: Settings = scope["app"].state.settings
    return settings


def get_settings(request: Request) -> Settings:
    """Настройки, с которыми собрано приложение.

    Модульного экземпляра `Settings()` нет: он связал бы маршруты с окружением процесса
    и сломал сборку приложения с тестовыми настройками.
    """
    return settings_of(request.scope)


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> User:
    """Пользователь по заголовку `Authorization: Bearer <токен>`; иначе 401.

    Пользователь читается из базы при каждом запросе: токен удалённого пользователя
    перестаёт работать сразу, не дожидаясь истечения своего срока.
    """
    if credentials is None:
        raise unauthorized()
    try:
        user_id = decode_access_token(
            credentials.credentials,
            secret=settings.effective_jwt_secret.get_secret_value(),
        )
    except InvalidTokenError as error:
        # В журнал — только класс ошибки и причина: никогда сам токен.
        logger.info("Токен доступа отклонён: %s (%s)", type(error).__name__, error.reason)
        raise unauthorized() from None
    user = await session.get(User, user_id)
    if user is None:
        logger.info("Токен доступа отклонён: пользователь не существует")
        raise unauthorized()
    return user


# Параметр защищённого маршрута: `user: CurrentUser`. Заявленная здесь же схема
# `HTTPBearer` попадает в контракт как схема безопасности операции.
CurrentUser = Annotated[User, Depends(get_current_user)]


def current_user_response(user: User) -> UserResponse:
    """Пользователь в теле ответа (`GET /api/me` и другие маршруты о текущем пользователе)."""
    return UserResponse(id=user.id, name=user.name, telegram_id=user.telegram_id)


# --- Доступ к счёту: общие проверки и описания ответов маршрутов с `{account_id}` ---

NOT_FOUND_DETAIL = "Not Found"
ACCOUNT_NOT_FOUND_DESCRIPTION = "Счёт не существует или недоступен пользователю"

# 404 переименования, удаления и вложенных маршрутов — с проектной моделью ошибки; для
# несуществующего и для недоступного счёта ответ один и тот же.
ACCOUNT_NOT_FOUND_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_404_NOT_FOUND: {
        "model": ErrorResponse,
        "description": ACCOUNT_NOT_FOUND_DESCRIPTION,
    }
}


def account_not_found() -> HTTPException:
    """Единый ответ 404 для счёта, которого нет или который недоступен пользователю.

    Текст — как у несуществующего маршрута: по ответу нельзя узнать, существует ли счёт.
    Создаётся при каждом отказе — по той же причине, что `unauthorized()`.
    """
    return HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)


FORBIDDEN_DETAIL = "Forbidden"
OWNER_ONLY_DESCRIPTION = "Счёт доступен пользователю, но управлять им может только владелец"

# 403 маршрутов управления счётом (переименование, удаление, приглашения, участники):
# счёт пользователю виден, но не принадлежит ему.
OWNER_ONLY_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_403_FORBIDDEN: {"model": ErrorResponse, "description": OWNER_ONLY_DESCRIPTION}
}


async def get_visible_account(session: AsyncSession, *, account_id: UUID, user_id: UUID) -> Account:
    """Счёт, видимый пользователю; иначе 404 «Not Found».

    Обычная функция, которую маршрут вызывает первым делом внутри обработчика, а не
    зависимость FastAPI: зависимость выполнялась бы раньше проверки тела запроса, и
    `PATCH` участника с неверным телом отвечал бы 404/403 вместо 422 — порядок проверок
    «токен → данные запроса → счёт → право владельца» задан требованиями.
    """
    account = await find_visible_account(session, account_id=account_id, user_id=user_id)
    if account is None:
        raise account_not_found()
    return account


def require_owner(account: Account, *, user_id: UUID) -> None:
    """Счёт не принадлежит пользователю — 403 «Forbidden» (участнику счёт виден, но
    управлять им может только владелец).

    Вызывается после `get_visible_account`: посторонний получает 404 и до этой проверки
    не доходит. Экземпляр исключения создаётся при каждом отказе — как `unauthorized()`.
    """
    if not is_owned_by(account, user_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, FORBIDDEN_DETAIL)
