"""Маршруты счетов: список, создание, переименование и удаление.

Все четыре — защищённые (`CurrentUser`) и тонкие: проверка входных данных — рамкой, доступ
к данным — функциями модуля модели, одна явная фиксация на пишущий маршрут. Здесь нет ни
условия по `owner_id`, ни литерала роли: видимость решают `visible_to` (собственные и
общие счета), роль — `role_of`, а право управления — общие проверки доступа
`get_visible_account` и `require_owner` из `app/api/deps.py`. Порядок маршрутов задаёт
порядок операций в контракте."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    ACCOUNT_NOT_FOUND_RESPONSE,
    OWNER_ONLY_RESPONSE,
    TOO_LARGE_RESPONSE,
    UNAUTHORIZED_TOKEN_RESPONSE,
    CurrentUser,
    account_not_found,
    get_visible_account,
    require_owner,
)
from app.core.db import get_session
from app.models.account import (
    Account,
    delete_owned_account,
    list_visible_accounts,
    rename_owned_account,
    role_of,
)
from app.schemas.accounts import AccountListResponse, AccountNameRequest, AccountResponse

router = APIRouter()


def account_response(
    *,
    account_id: UUID,
    name: str,
    owner_id: UUID,
    created_at: datetime,
    user_id: UUID,
) -> AccountResponse:
    """Счёт в теле ответа: роль вычисляется `role_of` относительно пользователя запроса.

    Строится из известных значений — объекту таблицы соответствовать не обязана: ответ
    переименования собирается из `RETURNING` без повторного чтения.
    """
    return AccountResponse(
        id=account_id,
        name=name,
        role=role_of(owner_id, user_id),
        created_at=created_at,
    )


@router.get(
    "",
    summary="Счета",
    response_model=AccountListResponse,
    responses=UNAUTHORIZED_TOKEN_RESPONSE,
)
async def get_accounts(
    user: CurrentUser, session: Annotated[AsyncSession, Depends(get_session)]
) -> AccountListResponse:
    """Возвращает счета, доступные пользователю, — собственные и общие (с совместным
    доступом), — в порядке создания: по возрастанию времени создания, при равном времени —
    по возрастанию идентификатора."""
    accounts = await list_visible_accounts(session, user_id=user.id)
    return AccountListResponse(
        [
            account_response(
                account_id=account.id,
                name=account.name,
                owner_id=account.owner_id,
                created_at=account.created_at,
                user_id=user.id,
            )
            for account in accounts
        ]
    )


@router.post(
    "",
    summary="Создание счёта",
    status_code=201,
    response_model=AccountResponse,
    responses={**UNAUTHORIZED_TOKEN_RESPONSE, **TOO_LARGE_RESPONSE},
)
async def post_account(
    payload: AccountNameRequest,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AccountResponse:
    """Создаёт счёт с заданным именем; владелец — пользователь, которому выдан токен.

    Пробельные символы по краям имени отбрасываются; имя должно остаться длиной
    от 1 до 100 символов, иначе ответ — 422.
    """
    account = Account(name=payload.name, owner_id=user.id)
    session.add(account)
    # `get_session` не фиксирует изменения — это делает маршрут, один раз после записи.
    # После фиксации у объекта заполнены `id` и метки — повторное чтение не нужно.
    await session.commit()
    return account_response(
        account_id=account.id,
        name=account.name,
        owner_id=account.owner_id,
        created_at=account.created_at,
        user_id=user.id,
    )


@router.patch(
    "/{account_id}",
    summary="Переименование счёта",
    response_model=AccountResponse,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **ACCOUNT_NOT_FOUND_RESPONSE,
        **OWNER_ONLY_RESPONSE,
        **TOO_LARGE_RESPONSE,
    },
)
async def patch_account(
    account_id: UUID,
    payload: AccountNameRequest,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AccountResponse:
    """Переименовывает счёт, которым владеет пользователь.

    Имя — 1–100 символов после отбрасывания пробелов по краям. Счёт, которого нет или
    который недоступен пользователю, отвечает 404; участнику счёта — 403.
    """
    # Проверки доступа — в обработчике, после всех 422: 404 (счёт), затем 403 (владение).
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    require_owner(account, user_id=user.id)
    renamed = await rename_owned_account(
        session, account_id=account_id, user_id=user.id, name=payload.name
    )
    if renamed is None:
        # Возможно только в гонке с удалением счёта — тот же ответ, что и выше.
        raise account_not_found()
    owner_id, created_at = renamed
    await session.commit()
    # Ответ — из известных значений (`RETURNING`), без повторного чтения счёта.
    return account_response(
        account_id=account_id,
        name=payload.name,
        owner_id=owner_id,
        created_at=created_at,
        user_id=user.id,
    )


@router.delete(
    "/{account_id}",
    summary="Удаление счёта",
    status_code=204,
    response_class=Response,
    responses={**UNAUTHORIZED_TOKEN_RESPONSE, **ACCOUNT_NOT_FOUND_RESPONSE, **OWNER_ONLY_RESPONSE},
)
async def delete_account(
    account_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Удаляет счёт, которым владеет пользователь, вместе с его приглашениями и доступами.

    Счёт, которого нет или который недоступен пользователю, отвечает 404; участнику
    счёта — 403.
    """
    # Проверки доступа — в обработчике, после всех 422: 404 (счёт), затем 403 (владение).
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    require_owner(account, user_id=user.id)
    deleted = await delete_owned_account(session, account_id=account_id, user_id=user.id)
    if deleted == 0:
        # Возможно только в гонке с удалением счёта — тот же ответ, что и выше.
        raise account_not_found()
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
