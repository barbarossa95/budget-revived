"""Маршруты операций: список, создание, изменение, удаление, переход между группами и
балансы счёта.

Все маршруты — защищённые (`CurrentUser`) и тонкие: доступ к счёту проверяет общая функция
`get_visible_account` (видимый счёт или 404), данные — функции модуля модели, каждая из
которых несёт то же условие видимости; одна явная фиксация на пишущий маршрут. Владелец и
участник счёта имеют полные права, поэтому `require_owner` здесь не нужен. Проверки доступа
вызываются внутри обработчика (а не зависимостью FastAPI), поэтому идут после всех 422:
порядок «токен → данные запроса → видимость счёта → правило операции» одинаков для всех
маршрутов — правило даты при создании проверяет схема тела, поэтому оно идёт вместе
с данными запроса, до видимости счёта. Порядок маршрутов задаёт порядок операций
в контракте."""

from typing import Annotated, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    ACCOUNT_NOT_FOUND_RESPONSE,
    NOT_FOUND_DETAIL,
    TOO_LARGE_RESPONSE,
    UNAUTHORIZED_TOKEN_RESPONSE,
    CurrentUser,
    get_visible_account,
)
from app.core.db import get_session
from app.core.json_body import StrictJSONRoute
from app.models.base import utc_now
from app.models.operation import (
    DATED_GROUPS,
    Operation,
    OperationGroup,
    OperationType,
    account_balances,
    amount_minor,
    delete_visible_operation,
    find_visible_operation,
    format_amount,
    list_operations,
    local_today,
    transition_operation,
    update_visible_operation,
)
from app.schemas.auth import ErrorResponse
from app.schemas.operations import (
    AccountBalancesResponse,
    OperationCreateRequest,
    OperationListResponse,
    OperationResponse,
    OperationTransitionRequest,
    OperationUpdateRequest,
)

router = APIRouter(route_class=StrictJSONRoute)

DATE_REQUIRED_DETAIL = "Операциям в группах «Куплено» и «Запланировано» нужна дата"
OPERATION_NOT_FOUND_DESCRIPTION = "Операция не существует или недоступен пользователю"
VALIDATION_OR_DATE_DESCRIPTION = (
    "Ошибка валидации запроса либо операция в группах «Куплено» и «Запланировано» без даты"
)

# Поля тела изменения → колонки таблицы (`amount` превращается в число в маршруте).
COLUMN_NAMES = {"amount": "amount_minor", "group": "op_group"}

# 404 с проектной моделью ошибки; текст — как у несуществующего маршрута, поэтому по
# ответу нельзя узнать, существует ли операция.
OPERATION_NOT_FOUND_RESPONSE: dict[int | str, dict[str, object]] = {
    status.HTTP_404_NOT_FOUND: {
        "model": ErrorResponse,
        "description": OPERATION_NOT_FOUND_DESCRIPTION,
    }
}


def validation_or_response(description: str) -> dict[int | str, dict[str, object]]:
    """Ответ 422, который бывает двух форм — стандартный список ошибок валидации и строка
    проекта для «делового» отказа.

    OpenAPI допускает один ответ на код, поэтому ответ объявлен объединением обеих схем;
    явная запись заменяет стандартный 422 FastAPI, поэтому ссылка на `HTTPValidationError`
    написана руками (компонент есть в контракте, пока у какого-то маршрута есть
    стандартный 422) — как `VALIDATION_OR_OWNER_REMOVAL_RESPONSE` в `app/api/sharing.py`.
    """
    return {
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": description,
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


VALIDATION_OR_DATE_RESPONSE = validation_or_response(VALIDATION_OR_DATE_DESCRIPTION)
INVALID_TRANSITION_DETAIL = (
    "Переход возможен только из «Кандидат» в «Запланировано» и из «Запланировано» в «Куплено»"
)
VALIDATION_OR_TRANSITION_DESCRIPTION = (
    "Ошибка валидации запроса либо недопустимый переход между группами"
)
VALIDATION_OR_TRANSITION_RESPONSE = validation_or_response(VALIDATION_OR_TRANSITION_DESCRIPTION)

# Цель перехода → группа, из которой этот переход допустим: в запланированные переходят
# только кандидаты, в купленные — только запланированные.
TRANSITION_SOURCES: dict[OperationGroup, OperationGroup] = {
    "planned": "candidate",
    "purchased": "planned",
}


def operation_response(operation: Operation) -> OperationResponse:
    """Операция в теле ответа: сумма — канонической строкой с двумя знаками, колонка
    `op_group` — полем `group`; автора и метку изменения клиент не получает.

    Тип и группа хранятся строками: допустимые значения гарантирует база (проверочные
    ограничения), поэтому здесь они приведены к литеральным типам схемы ответа.
    """
    return OperationResponse(
        id=operation.id,
        amount=format_amount(operation.amount_minor),
        type=cast("OperationType", operation.type),
        description=operation.description,
        date=operation.date,
        group=cast("OperationGroup", operation.op_group),
        created_at=operation.created_at,
    )


@router.get(
    "/accounts/{account_id}/operations",
    summary="Операции счёта",
    response_model=OperationListResponse,
    responses={**UNAUTHORIZED_TOKEN_RESPONSE, **ACCOUNT_NOT_FOUND_RESPONSE},
)
async def get_operations(
    account_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
    group: Annotated[
        OperationGroup | None,
        Query(
            description="Необязательный фильтр по группе: `purchased`, `planned` или `candidate`."
        ),
    ] = None,
) -> OperationListResponse:
    """Операции счёта, доступного пользователю (владельцу или участнику), — по убыванию
    даты, при равной дате — по убыванию времени создания; операции без даты — в конце.
    Необязательный параметр `group` оставляет только операции одной группы."""
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    operations = await list_operations(session, account_id=account.id, user_id=user.id, group=group)
    return OperationListResponse([operation_response(operation) for operation in operations])


@router.post(
    "/accounts/{account_id}/operations",
    summary="Создание операции",
    status_code=201,
    response_model=OperationResponse,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **ACCOUNT_NOT_FOUND_RESPONSE,
        **TOO_LARGE_RESPONSE,
    },
)
async def post_operation(
    account_id: UUID,
    payload: OperationCreateRequest,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> OperationResponse:
    """Создаёт операцию в счёте, доступном пользователю (владельцу или участнику).

    Сумма — строка с двумя знаками («1234.56»), больше нуля; число JSON — 422. Дата —
    календарная, `ГГГГ-ММ-ДД`: для групп «Куплено» и «Запланировано» обязательна, «Кандидат»
    может быть без даты. Описание — до 255 символов в одну строку: пробелы по краям
    отбрасываются, пустое описание — «без описания». Посторонние поля тела отбрасываются:
    счёт задаётся путём, идентификатор, автора и метки назначает сервер.
    """
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    # Создание — обычная вставка: окно между проверкой счёта и записью принято (design.md).
    operation = Operation(
        account_id=account.id,
        amount_minor=amount_minor(payload.amount),
        type=payload.type,
        description=payload.description,
        date=payload.date,
        op_group=payload.group,
        created_by=user.id,
    )
    session.add(operation)
    # `get_session` не фиксирует изменения — это делает маршрут, один раз после записи.
    # После фиксации у объекта заполнены `id` и метки — повторное чтение не нужно.
    await session.commit()
    return operation_response(operation)


@router.get(
    "/accounts/{account_id}/balances",
    summary="Баланс и прогноз счёта",
    response_model=AccountBalancesResponse,
    responses={**UNAUTHORIZED_TOKEN_RESPONSE, **ACCOUNT_NOT_FOUND_RESPONSE},
)
async def get_balances(
    account_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AccountBalancesResponse:
    """Баланс и прогноз счёта, доступного пользователю (владельцу или участнику).

    `balance` — доходы минус расходы по купленным операциям; `projected_balance` —
    `balance` плюс доходы минус расходы по запланированным. Кандидаты не считаются. Суммы —
    десятичные строки с двумя знаками, отрицательные — со знаком `-`.
    """
    account = await get_visible_account(session, account_id=account_id, user_id=user.id)
    balance, projected_balance = await account_balances(
        session, account_id=account.id, user_id=user.id
    )
    return AccountBalancesResponse(
        balance=format_amount(balance),
        projected_balance=format_amount(projected_balance),
    )


@router.patch(
    "/operations/{operation_id}",
    summary="Изменение операции",
    response_model=OperationResponse,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **OPERATION_NOT_FOUND_RESPONSE,
        **TOO_LARGE_RESPONSE,
        **VALIDATION_OR_DATE_RESPONSE,
    },
)
async def patch_operation(
    operation_id: UUID,
    payload: OperationUpdateRequest,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> OperationResponse:
    """Изменяет только перечисленные в теле поля операции счёта, доступного пользователю
    (владельцу или участнику), — включая группу.

    Отсутствующее в теле поле не меняется; `null` для `description` или `date` очищает
    значение, а для `amount`, `type` или `group` — 422. Тело без полей — 200 без изменений.
    Операция не может остаться в группах «Куплено» или «Запланировано» без даты — 422.
    """
    stored = await find_visible_operation(session, operation_id=operation_id, user_id=user.id)
    if stored is None:
        # Не существует и недоступна — один и тот же ответ.
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        # Пустой `PATCH` «ничего не менять»: ни оператора записи, ни смены метки изменения.
        return operation_response(stored)
    # Эффективные группа и дата — из тела, если поле в нём есть, иначе хранимые: правило
    # зависит от хранимого состояния, поэтому проверяется здесь, а не схемой.
    group = changes.get("group", stored.op_group)
    operation_date = changes.get("date", stored.date)
    if group in DATED_GROUPS and operation_date is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, DATE_REQUIRED_DETAIL)
    values: dict[str, object] = {
        COLUMN_NAMES.get(name, name): value for name, value in changes.items()
    }
    if "amount" in changes:
        values["amount_minor"] = amount_minor(payload.amount)
    # Один оператор с условием видимости: право проверяет сама запись.
    updated = await update_visible_operation(
        session, operation_id=operation_id, user_id=user.id, values=values, now=utc_now()
    )
    if updated is None:
        # Возможно только в гонке с отзывом доступа или удалением — тот же 404.
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    await session.commit()
    return operation_response(updated)


@router.delete(
    "/operations/{operation_id}",
    summary="Удаление операции",
    status_code=204,
    response_class=Response,
    responses={**UNAUTHORIZED_TOKEN_RESPONSE, **OPERATION_NOT_FOUND_RESPONSE},
)
async def delete_operation(
    operation_id: UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Удаляет операцию счёта, доступного пользователю (владельцу или участнику).

    Операция, которой нет, которая недоступна пользователю или уже удалена, — 404.
    """
    # Один оператор с условием видимости: право проверяет сама запись.
    if await delete_visible_operation(session, operation_id=operation_id, user_id=user.id) == 0:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/operations/{operation_id}/transition",
    summary="Переход между группами",
    response_model=OperationResponse,
    responses={
        **UNAUTHORIZED_TOKEN_RESPONSE,
        **OPERATION_NOT_FOUND_RESPONSE,
        **TOO_LARGE_RESPONSE,
        **VALIDATION_OR_TRANSITION_RESPONSE,
    },
)
async def post_transition(
    operation_id: UUID,
    payload: OperationTransitionRequest,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> OperationResponse:
    """Переводит операцию счёта, доступного пользователю (владельцу или участнику), в
    следующую группу.

    Переходы только вперёд: «Кандидат» → «Запланировано» (кандидату без даты ставится
    сегодняшняя дата сервера) и «Запланировано» → «Куплено» (дата сохраняется). Иной
    переход, в том числе назад, — 422; назад группа меняется обычным изменением.
    """
    # Один условный оператор без предварительного чтения: текущая группа — его предусловие,
    # поэтому повторный или конфликтующий запрос не находит строк. «Сегодня» вычисляется
    # здесь один раз и передаётся в функцию данных параметром.
    moved = await transition_operation(
        session,
        operation_id=operation_id,
        user_id=user.id,
        expected_group=TRANSITION_SOURCES[payload.to],
        to=payload.to,
        today=local_today(),
        now=utc_now(),
    )
    if moved is None:
        # Ноль строк: операция не видна (404) либо переход недопустим (422). На пути
        # отказа — ровно одно чтение, чтобы различить исходы.
        if (
            await find_visible_operation(session, operation_id=operation_id, user_id=user.id)
            is None
        ):
            raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND_DETAIL)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, INVALID_TRANSITION_DETAIL)
    await session.commit()
    return operation_response(moved)
