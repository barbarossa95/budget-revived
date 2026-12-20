"""Маршруты совместного доступа: приглашения к счёту, участники и присоединение по токену.

Все маршруты — защищённые (`CurrentUser`) и тонкие: доступ к счёту проверяют общие
функции `get_visible_account` (видимый счёт или 404) и `require_owner` (403 участнику),
данные — функции модулей моделей. Проверки доступа вызываются внутри обработчика (а не
зависимостью FastAPI), поэтому идут после всех 422: порядок «токен → данные запроса →
счёт → право владельца → приглашение или участник» одинаков для всех маршрутов. Токен
приглашения показывается один раз — в ответе создания; маршруты ничего не пишут в журнал,
а токен приходит только в теле запроса (журнал доступа записывает адреса). Порядок
маршрутов задаёт порядок операций в контракте."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    ACCOUNT_NOT_FOUND_RESPONSE,
    NOT_FOUND_DETAIL,
    OWNER_ONLY_RESPONSE,
    TOO_LARGE_RESPONSE,
    UNAUTHORIZED_TOKEN_RESPONSE,
    CurrentUser,
    get_settings,
    get_visible_account,
    require_owner,
)
from app.core.config import Settings
from app.core.db import get_session
from app.core.json_body import StrictJSONRoute
from app.models.account import (
    Account,
    is_owned_by,
    list_account_members,
    remove_account_member,
)
from app.models.account_invite import (
    MAX_ACTIVE_INVITES_PER_ACCOUNT,
    add_account_member,
    count_active_invites,
    create_account_invite,
    find_active_invite,
    generate_invite_token,
    hash_invite_token,
    list_active_invites,
    revoke_account_invite,
    revoke_active_invites,
)
from app.models.base import utc_now
from app.schemas.accounts import AccountResponse, account_response
from app.schemas.auth import ErrorResponse
from app.schemas.sharing import (
    InviteCreatedResponse,
    InviteJoinRequest,
    InviteListResponse,
    InviteResponse,
    MemberListResponse,
    MemberResponse,
)

router = APIRouter(route_class=StrictJSONRoute)

TOO_MANY_INVITES_DETAIL = "Слишком много активных приглашений"
# Предел — из константы правила продукта, а не литералом в тексте.
TOO_MANY_INVITES_DESCRIPTION = (
    f"Активных приглашений счёта уже {MAX_ACTIVE_INVITES_PER_ACCOUNT}: "
    "отзовите одно из них или дождитесь истечения срока"
)
# Описание операции создания — для автора клиента; задано параметром `description`
# маршрута (а не docstring), потому что число предела подставляется из константы.
POST_INVITE_DESCRIPTION = (
    "Создаёт приглашение к счёту, которым владеет пользователь. Тела запроса нет.\n\n"
    "Токен показывается только в этом ответе и повторно недоступен: в базе хранится его\n"
    "хеш. Ссылку составляет клиент — `<origin>/join/<token>` или\n"
    "`https://t.me/<bot_username>/app?startapp=<token>`. Приглашение действует\n"
    "`INVITE_EXPIRES_SECONDS` секунд и принимается любым числом пользователей до отзыва.\n"
    f"Когда активных приглашений счёта уже {MAX_ACTIVE_INVITES_PER_ACCOUNT}, ответ — 409."
)
OWN_ACCOUNT_DETAIL = "Вы владелец этого счёта"
OWN_ACCOUNT_DESCRIPTION = "Отправитель запроса — владелец счёта"
OWNER_NOT_REMOVABLE_DETAIL = "Владелец счёта не может быть удалён из участников"
OWNER_NOT_REMOVABLE_DESCRIPTION = "Ошибка валидации запроса либо попытка удалить владельца счёта"
INVITE_NOT_FOUND_DESCRIPTION = (
    "Счёт недоступен; приглашение неизвестно, отозвано, истекло или принадлежит другому счёту"
)
MEMBER_NOT_FOUND_DESCRIPTION = "Счёт недоступен; пользователь не участник этого счёта"
JOIN_NOT_FOUND_DESCRIPTION = "Токен приглашения неизвестен, отозван или истёк"

# 404 с проектной моделью ошибки; текст — как у несуществующего маршрута, поэтому по
# ответу нельзя узнать, существует ли счёт, приглашение или участник.
INVITE_NOT_FOUND_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_404_NOT_FOUND: {"model": ErrorResponse, "description": INVITE_NOT_FOUND_DESCRIPTION}
}
MEMBER_NOT_FOUND_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_404_NOT_FOUND: {"model": ErrorResponse, "description": MEMBER_NOT_FOUND_DESCRIPTION}
}
JOIN_NOT_FOUND_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_404_NOT_FOUND: {"model": ErrorResponse, "description": JOIN_NOT_FOUND_DESCRIPTION}
}

# 422 удаления участника бывает двух форм — стандартный список ошибок валидации и строка
# проекта для случая владельца, — а OpenAPI допускает один ответ на код. Ответ объявлен
# явно объединением обеих схем; явная запись заменяет стандартный 422 FastAPI, поэтому
# ссылка на `HTTPValidationError` написана руками (компонент есть в контракте, пока у
# какого-то маршрута есть стандартный 422).
VALIDATION_OR_OWNER_REMOVAL_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_422_UNPROCESSABLE_CONTENT: {
        "description": OWNER_NOT_REMOVABLE_DESCRIPTION,
        "content": {
            "application/json": {
                "schema": {
                    "anyOf": [
                        {"$ref": "#/components/schemas/HTTPValidationError"},
                        {"$ref": "#/components/schemas/ErrorResponse"},
                    ]
                }
            }
        },
    }
}


@router.post(
    "/accounts/{account_id}/invites",
    summary="Создание приглашения",
    description=POST_INVITE_DESCRIPTION,
    status_code=201,
    response_model=InviteCreatedResponse,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **ACCOUNT_NOT_FOUND_RESPONSE,
        **OWNER_ONLY_RESPONSE,
        status.HTTP_409_CONFLICT: {
            "model": ErrorResponse,
            "description": TOO_MANY_INVITES_DESCRIPTION,
        },
    },
)
async def post_invite(
    account_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> InviteCreatedResponse:
    """Создаёт приглашение к счёту владельца (тела запроса нет); описание операции для
    автора клиента — `POST_INVITE_DESCRIPTION`."""
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    require_owner(account, user_id=user.id)
    now = utc_now()
    active = await count_active_invites(session, account_id=account.id, now=now)
    if active >= MAX_ACTIVE_INVITES_PER_ACCOUNT:
        # Запрос корректен — отказывает состояние счёта, которое меняется без изменения
        # запроса (отзыв, истечение срока): это конфликт, а не ошибка валидации.
        raise HTTPException(status.HTTP_409_CONFLICT, TOO_MANY_INVITES_DETAIL)
    token = generate_invite_token()
    invite = create_account_invite(
        session,
        account_id=account.id,
        created_by=user.id,
        token=token,
        now=now,
        expires_seconds=settings.invite_expires_seconds,
    )
    await session.commit()
    return InviteCreatedResponse(
        id=invite.id,
        token=token,
        expires_at=invite.expires_at,
        created_at=invite.created_at,
    )


@router.get(
    "/accounts/{account_id}/invites",
    summary="Активные приглашения",
    response_model=InviteListResponse,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **ACCOUNT_NOT_FOUND_RESPONSE,
        **OWNER_ONLY_RESPONSE,
    },
)
async def get_invites(
    account_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> InviteListResponse:
    """Активные — не отозванные и не истёкшие — приглашения счёта, которым владеет
    пользователь, в порядке создания. Токены не возвращаются: токен показывается только
    в ответе создания приглашения."""
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    require_owner(account, user_id=user.id)
    invites = await list_active_invites(session, account_id=account.id, now=utc_now())
    return InviteListResponse(
        [
            InviteResponse(id=invite.id, created_at=invite.created_at, expires_at=invite.expires_at)
            for invite in invites
        ]
    )


@router.delete(
    "/accounts/{account_id}/invites/{invite_id}",
    summary="Отзыв приглашения",
    status_code=204,
    response_class=Response,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **OWNER_ONLY_RESPONSE,
        **INVITE_NOT_FOUND_RESPONSE,
    },
)
async def delete_invite(
    account_id: UUID,
    invite_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Отзывает действующее приглашение счёта, которым владеет пользователь: ссылка
    перестаёт работать сразу, а место освобождается для нового приглашения.

    Приглашение неизвестное, уже отозванное, истёкшее или принадлежащее другому счёту —
    404 (существование приглашения в другом счёте не раскрывается).
    """
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    require_owner(account, user_id=user.id)
    revoked = await revoke_account_invite(
        session, account_id=account.id, invite_id=invite_id, now=utc_now()
    )
    if revoked == 0:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/accounts/{account_id}/members",
    summary="Участники счёта",
    response_model=MemberListResponse,
    responses={**UNAUTHORIZED_TOKEN_RESPONSE, **ACCOUNT_NOT_FOUND_RESPONSE},
)
async def get_members(
    account_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> MemberListResponse:
    """Владелец и участники счёта, доступного пользователю (владельцу или участнику):
    владелец первым — с моментом создания счёта, далее участники по времени
    присоединения."""
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    members = await list_account_members(session, account=account)
    return MemberListResponse(
        [
            MemberResponse(
                user_id=member.user_id,
                name=member.name,
                role=member.role,
                joined_at=member.joined_at,
            )
            for member in members
        ]
    )


@router.delete(
    "/accounts/{account_id}/members/{user_id}",
    summary="Удаление участника",
    status_code=204,
    response_class=Response,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **OWNER_ONLY_RESPONSE,
        **MEMBER_NOT_FOUND_RESPONSE,
        **VALIDATION_OR_OWNER_REMOVAL_RESPONSE,
    },
)
async def delete_member(
    account_id: UUID,
    user_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Удаляет участника из счёта, которым владеет пользователь.

    Удалённый сразу теряет доступ к счёту, а все действующие приглашения счёта
    отзываются: остальным приглашённым понадобится новая ссылка. Пользователь — не
    участник этого счёта (в том числе уже удалённый) — 404, приглашения не меняются;
    попытка удалить владельца — 422.
    """
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    require_owner(account, user_id=user.id)
    if is_owned_by(account, user_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, OWNER_NOT_REMOVABLE_DETAIL)
    now = utc_now()
    if await remove_account_member(session, account_id=account.id, user_id=user_id) == 0:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    # Удаление и отзыв — в одной фиксации: либо удалены и участник, и его ссылки, либо
    # не изменилось ничего.
    await revoke_active_invites(session, account_id=account.id, now=now)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/invites/join",
    summary="Присоединение по приглашению",
    response_model=AccountResponse,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **TOO_LARGE_RESPONSE,
        **JOIN_NOT_FOUND_RESPONSE,
        status.HTTP_409_CONFLICT: {"model": ErrorResponse, "description": OWN_ACCOUNT_DESCRIPTION},
    },
)
async def post_join(
    payload: InviteJoinRequest,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AccountResponse:
    """Присоединяет пользователя к счёту приглашения и возвращает счёт с `role` `member`.

    Токен передаётся в теле запроса, а не в адресе: адреса запросов попадают в журнал
    доступа. Для участника запрос идемпотентен; владелец счёта получает 409; неизвестный,
    отозванный или истёкший токен — 404.
    """
    now = utc_now()
    token_hash = hash_invite_token(payload.token)
    invite = await find_active_invite(session, token_hash=token_hash, now=now)
    if invite is None:
        # Неизвестный, отозванный и истёкший токен — один и тот же ответ и тот же путь.
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    account = await session.get(Account, invite.account_id)
    if account is None:
        # Гонка с удалением счёта: строка приглашения каскадом уже уходит.
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    if is_owned_by(account, user.id):
        raise HTTPException(status.HTTP_409_CONFLICT, OWN_ACCOUNT_DETAIL)
    # Запись участника условна: приглашение должно быть активно в момент записи. Чтение
    # выше транзакцию не открывает, поэтому без этого условия присоединение, прочитавшее
    # приглашение до удаления участника, вставляло бы запись уже после него — и возвращало
    # бы пользователя в счёт.
    inserted = await add_account_member(session, invite_id=invite.id, user_id=user.id, now=now)
    if not inserted and await find_active_invite(session, token_hash=token_hash, now=now) is None:
        # Приглашение отозвано (или истекло) между чтением и записью — как правило, это
        # удаление пользователя владельцем. Запись не вставлена: то же 404, что и выше.
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    await session.commit()
    return account_response(
        account_id=account.id,
        name=account.name,
        owner_id=account.owner_id,
        created_at=account.created_at,
        user_id=user.id,
    )
