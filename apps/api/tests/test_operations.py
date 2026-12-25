"""Тесты маршрутов операций `/api/accounts/{account_id}/operations` и
`/api/operations/{operation_id}` — по одному сосредоточенному тесту на требование: список,
фильтр по группе, создание, сумма, тип и группа, дата, обязательность даты, описание,
изменение и правило даты, удаление, переходы, метки времени, токен, порядок проверок,
доступ владельца и участника, идентификаторы в пути."""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import func, select, update

from app.core.request_limits import MAX_REQUEST_BODY_BYTES, REQUEST_TOO_LARGE_DETAIL
from app.models.operation import Operation
from tests.accounts import NOT_FOUND_BODY, make_account
from tests.helpers import UTC_OFFSET, app_session
from tests.operations import (
    make_operation,
    operation_path,
    operations_path,
    transition_path,
)
from tests.sharing import make_member
from tests.telegram import bearer_headers, make_user, rejected_requests, token_for

# Элемент списка и тело ответа создания, изменения и перехода — ровно эти поля.
RESPONSE_FIELDS = {"id", "amount", "type", "description", "date", "group", "created_at"}
# «Деловые» 422 — с пояснением строкой; текст видит пользователь, поэтому сверен дословно.
DATE_REQUIRED_BODY = {"detail": "Операциям в группах «Куплено» и «Запланировано» нужна дата"}
INVALID_TRANSITION_BODY = {
    "detail": "Переход возможен только из «Кандидат» в «Запланировано» и из «Запланировано» "
    "в «Куплено»"
}
# Тело 401 — как у `/api/me`: одинаково для любого защищённого маршрута.
UNAUTHORIZED_BODY = {"detail": "Недействительный или просроченный токен"}
ME_PATH = "/api/me"
# Тело, не являющееся корректным JSON (незакрытая строка), — отправляется байтами:
# httpx для `content=` заголовок `Content-Type` не добавляет.
NOT_JSON = b'{"amount": "1234.56'
JSON_CONTENT_TYPE = {"Content-Type": "application/json"}


async def headers_of(app: FastAPI, user_id: uuid.UUID | None = None) -> dict[str, str]:
    """Заголовки действительного запроса от нового (или заданного) пользователя."""
    owner_id = user_id if user_id is not None else await make_user(app)
    return bearer_headers(token_for(owner_id))


def new_operation(**overrides: Any) -> dict[str, Any]:
    """Корректное тело создания: расход «1234.56» 20 декабря 2026, группа «Куплено»."""
    body: dict[str, Any] = {
        "amount": "1234.56",
        "type": "expense",
        "group": "purchased",
        "date": "2026-12-20",
    }
    body.update(overrides)
    return body


async def create_operation(
    client: httpx.AsyncClient,
    account_id: uuid.UUID | str,
    headers: dict[str, str] | None = None,
    body: dict[str, Any] | None = None,
) -> httpx.Response:
    """`POST` создания операции; тело по умолчанию корректное (`headers=None` — без токена)."""
    return await client.post(
        operations_path(account_id), json=new_operation() if body is None else body, headers=headers
    )


def ids_of(body: list[dict[str, Any]]) -> list[uuid.UUID]:
    return [uuid.UUID(item["id"]) for item in body]


def created_at_of(body: dict[str, Any]) -> datetime:
    """`created_at` тела ответа, разобранный как дата ISO 8601."""
    return datetime.fromisoformat(body["created_at"])


async def operation_count(app: FastAPI, account_id: uuid.UUID) -> int:
    """Число операций счёта в базе (база у тестов общая — счёт идёт по счёту)."""
    async with app_session(app) as session:
        statement = (
            select(func.count()).select_from(Operation).where(Operation.account_id == account_id)
        )
        count: int = (await session.execute(statement)).scalar_one()
    return count


async def stored_author(app: FastAPI, operation_id: uuid.UUID) -> uuid.UUID | None:
    """Автор операции из базы — скалярным `SELECT` в новом сеансе."""
    async with app_session(app) as session:
        statement = select(Operation.created_by).where(Operation.id == operation_id)
        author: uuid.UUID | None = (await session.execute(statement)).scalar_one_or_none()
    return author


async def stored_amount(app: FastAPI, operation_id: uuid.UUID) -> int | None:
    """Сумма операции в минорных единицах из базы или `None`, если операции нет."""
    async with app_session(app) as session:
        statement = select(Operation.amount_minor).where(Operation.id == operation_id)
        amount: int | None = (await session.execute(statement)).scalar_one_or_none()
    return amount


def validation_errors(response: httpx.Response) -> list[dict[str, Any]]:
    """`detail` ответа 422 — стандартный список ошибок валидации."""
    detail = response.json()["detail"]
    assert isinstance(detail, list)
    return detail


async def patch_operation(
    client: httpx.AsyncClient,
    operation_id: uuid.UUID | str,
    body: dict[str, Any],
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """`PATCH` операции с заданным телом (`headers=None` — запрос без токена)."""
    return await client.patch(operation_path(operation_id), json=body, headers=headers)


async def transition(
    client: httpx.AsyncClient,
    operation_id: uuid.UUID | str,
    to: str,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """Переход операции в группу `to` (`headers=None` — запрос без токена)."""
    return await client.post(transition_path(operation_id), json={"to": to}, headers=headers)


async def stored_operation(
    app: FastAPI, operation_id: uuid.UUID
) -> tuple[int, str, str | None, date | None, str] | None:
    """Сумма, тип, описание, дата и группа операции из базы — скалярным `SELECT` в новом
    сеансе; `None`, если операции нет."""
    async with app_session(app) as session:
        statement = select(
            Operation.amount_minor,
            Operation.type,
            Operation.description,
            Operation.date,
            Operation.op_group,
        ).where(Operation.id == operation_id)
        row = (await session.execute(statement)).one_or_none()
    if row is None:
        return None
    amount, type_, description, operation_date, op_group = row
    return int(amount), str(type_), description, operation_date, str(op_group)


async def stored_timestamps(
    app: FastAPI, operation_id: uuid.UUID
) -> tuple[datetime, datetime] | None:
    """Метки создания и изменения операции из базы — скалярным `SELECT` в новом сеансе."""
    async with app_session(app) as session:
        statement = select(Operation.created_at, Operation.updated_at).where(
            Operation.id == operation_id
        )
        row = (await session.execute(statement)).first()
    if row is None:
        return None
    created_at, updated_at = row
    return created_at, updated_at


# --- Список операций счёта ---


async def test_list_returns_operations_newest_first_without_date_last(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Нет операций — 200 и `[]`. Порядок: по убыванию даты, при равной дате — по убыванию
    времени создания, без даты — в конце; элемент — ровно семь полей, сумма — строка с двумя
    знаками, дата — `ГГГГ-ММ-ДД` или `null`, метка создания — UTC."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")

    empty = await client.get(operations_path(account_id), headers=headers)

    assert (empty.status_code, empty.json()) == (200, [])

    base = datetime(2026, 12, 1, tzinfo=UTC)
    expense_18 = await make_operation(
        app, account_id=account_id, op_group="purchased", date=date(2026, 12, 18), created_at=base
    )
    # Расход за 22-е создан на три часа позже дохода за тот же день — идёт первым.
    expense_22_later = await make_operation(
        app,
        account_id=account_id,
        op_group="purchased",
        date=date(2026, 12, 22),
        created_at=base + timedelta(hours=3),
    )
    income_22 = await make_operation(
        app,
        account_id=account_id,
        op_group="purchased",
        type="income",
        date=date(2026, 12, 22),
        created_at=base,
    )
    candidate_19 = await make_operation(
        app, account_id=account_id, op_group="candidate", date=date(2026, 12, 19), created_at=base
    )
    candidate_undated = await make_operation(
        app,
        account_id=account_id,
        op_group="candidate",
        date=None,
        created_at=base + timedelta(minutes=2),
    )

    response = await client.get(operations_path(account_id), headers=headers)

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    body = response.json()
    assert ids_of(body) == [
        expense_22_later,
        income_22,
        candidate_19,
        expense_18,
        candidate_undated,
    ]
    for item in body:
        assert set(item) == RESPONSE_FIELDS
        assert item["amount"] == "1.00"
        assert item["type"] in ("income", "expense")
        assert created_at_of(item).utcoffset() == UTC_OFFSET
    assert [item["date"] for item in body] == [
        "2026-12-22",
        "2026-12-22",
        "2026-12-19",
        "2026-12-18",
        None,
    ]
    assert [item["group"] for item in body] == [
        "purchased",
        "purchased",
        "candidate",
        "purchased",
        "candidate",
    ]


# --- Фильтр списка по группе ---


async def test_list_filters_by_group_and_rejects_unknown_group(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """`?group=planned` возвращает только запланированные; `?group=done` — 422 со стандартным
    списком ошибок по расположению `query`, `group`."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    await make_operation(app, account_id=account_id, op_group="purchased")
    planned_id = await make_operation(
        app, account_id=account_id, op_group="planned", date=date(2026, 12, 25)
    )
    await make_operation(app, account_id=account_id, op_group="candidate", date=None)

    filtered = await client.get(
        operations_path(account_id), params={"group": "planned"}, headers=headers
    )
    unknown = await client.get(
        operations_path(account_id), params={"group": "done"}, headers=headers
    )

    assert (filtered.status_code, ids_of(filtered.json())) == (200, [planned_id])
    assert unknown.status_code == 422
    errors = unknown.json()["detail"]
    assert isinstance(errors, list) and errors
    assert all(error["loc"] == ["query", "group"] for error in errors)


# --- Создание операции ---


async def test_create_returns_201_and_operation_appears_only_in_its_account_list(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """201 ровно с семью полями; посторонние поля тела (`id`, `account_id`, `created_at`)
    отброшены — идентификатор и метку назначает сервер; автор в базе — пользователь токена;
    операция входит в список своего счёта и не входит в список другого счёта владельца."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    other_id = await make_account(app, owner_id=user_id, name="Карта")
    forged_id = uuid.uuid4()
    before = datetime.now(UTC)

    response = await create_operation(
        client,
        account_id,
        headers,
        body=new_operation(
            id=str(forged_id),
            account_id=str(other_id),
            created_at="2000-01-01T00:00:00Z",
        ),
    )

    after = datetime.now(UTC)
    assert response.status_code == 201, response.text
    body = response.json()
    assert set(body) == RESPONSE_FIELDS
    assert (body["amount"], body["type"], body["group"], body["date"]) == (
        "1234.56",
        "expense",
        "purchased",
        "2026-12-20",
    )
    assert body["description"] is None
    assert created_at_of(body).utcoffset() == UTC_OFFSET
    assert before <= created_at_of(body) <= after
    operation_id = uuid.UUID(body["id"])
    assert operation_id != forged_id

    assert await stored_author(app, operation_id) == user_id
    listing = await client.get(operations_path(account_id), headers=headers)
    assert (listing.status_code, listing.json()) == (200, [body])
    other = await client.get(operations_path(other_id), headers=headers)
    assert (other.status_code, other.json()) == (200, [])


# --- Сумма операции ---


async def test_amount_is_a_decimal_string_greater_than_zero(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """«1234.56» — 201 и 123456 в базе; «01.00» — 201 с каноническим «1.00» в ответе.
    Число JSON, иной формат, нулевая сумма и превышение предела — 422 со стандартным
    списком по `body`, `amount`, операция не создана."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")

    accepted = await create_operation(client, account_id, headers)
    leading_zeros = await create_operation(
        client, account_id, headers, body=new_operation(amount="01.00")
    )

    assert (accepted.status_code, accepted.json()["amount"]) == (201, "1234.56")
    assert await stored_amount(app, uuid.UUID(accepted.json()["id"])) == 123456
    assert (leading_zeros.status_code, leading_zeros.json()["amount"]) == (201, "1.00")

    for amount in (1234.56, "12.3", "12", "0.00", "-5.00", "100000000.00"):
        response = await create_operation(
            client, account_id, headers, body=new_operation(amount=amount)
        )
        assert response.status_code == 422, (amount, response.text)
        errors = validation_errors(response)
        assert errors, amount
        assert all(error["loc"] == ["body", "amount"] for error in errors), (amount, errors)
    assert await operation_count(app, account_id) == 2


# --- Тип и группа операции ---


async def test_type_and_group_accept_only_known_values(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """«INCOME» в `type`, «done» в `group` и тело без `group` — 422 со стандартным списком
    и ошибкой по расположению соответствующего поля; операция не создана."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    without_group = new_operation()
    del without_group["group"]

    for body, location in (
        (new_operation(type="INCOME"), ["body", "type"]),
        (new_operation(group="done"), ["body", "group"]),
        (without_group, ["body", "group"]),
    ):
        response = await create_operation(client, account_id, headers, body=body)
        assert response.status_code == 422, (location, response.text)
        errors = validation_errors(response)
        assert errors and all(error["loc"] == location for error in errors), (location, errors)
    assert await operation_count(app, account_id) == 0


# --- Дата операции ---


async def test_date_must_be_a_calendar_date(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Дата со временем, число и несуществующая дата — 422 по `body`, `date`; операция
    не создана."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")

    for value in ("2026-12-20T00:00:00", 20261220, "2026-02-30"):
        response = await create_operation(
            client, account_id, headers, body=new_operation(date=value)
        )
        assert response.status_code == 422, (value, response.text)
        assert validation_errors(response), value
        assert all(error["loc"] == ["body", "date"] for error in validation_errors(response)), value
    assert await operation_count(app, account_id) == 0


# --- Дата обязательна для «Куплено» и «Запланировано» ---


async def test_dated_groups_require_a_date(app: FastAPI, client: httpx.AsyncClient) -> None:
    """«Куплено» без даты — 422 со стандартным списком, операция не создана; «Кандидат»
    без даты — 201 с `date`, равным `null`."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    undated = new_operation()
    del undated["date"]

    purchased = await create_operation(client, account_id, headers, body=undated)

    assert purchased.status_code == 422, purchased.text
    assert all(error["loc"] == ["body"] for error in validation_errors(purchased))
    assert await operation_count(app, account_id) == 0

    candidate = await create_operation(
        client, account_id, headers, body={**undated, "group": "candidate"}
    )

    assert (candidate.status_code, candidate.json()["date"]) == (201, None)


# --- Описание операции ---


async def test_description_is_trimmed_and_rejects_control_characters(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """«  Продукты  » сохраняется как «Продукты», «   » — как `null`; описание с переводом
    строки — 422, операция не создана."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")

    trimmed = await create_operation(
        client, account_id, headers, body=new_operation(description="  Продукты  ")
    )
    blank = await create_operation(
        client, account_id, headers, body=new_operation(description="   ")
    )
    multiline = await create_operation(
        client, account_id, headers, body=new_operation(description="Продукты\nБатарейки")
    )

    assert (trimmed.status_code, trimmed.json()["description"]) == (201, "Продукты")
    assert (blank.status_code, blank.json()["description"]) == (201, None)
    assert multiline.status_code == 422, multiline.text
    assert await operation_count(app, account_id) == 2


# --- Изменение операции ---


async def test_patch_changes_only_listed_fields(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Перечисленные в теле поля меняются, остальные (включая `id` и `created_at`) прежние,
    и элемент списка показывает то же; `null` очищает описание; группа меняется
    редактированием; пустое тело — 200 с тем же телом и без записи; `null` для `amount` —
    422 со стандартным списком по `body`, `amount`."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    created = (await create_operation(client, account_id, headers)).json()
    operation_id = uuid.UUID(created["id"])

    changed = await patch_operation(
        client,
        operation_id,
        {"amount": "1500.00", "description": "Продукты и бытовая химия"},
        headers,
    )

    assert changed.status_code == 200, changed.text
    body = changed.json()
    assert set(body) == RESPONSE_FIELDS
    assert body == {**created, "amount": "1500.00", "description": "Продукты и бытовая химия"}
    listing = await client.get(operations_path(account_id), headers=headers)
    assert listing.json() == [body]

    cleared = await patch_operation(client, operation_id, {"description": None}, headers)
    regrouped = await patch_operation(client, operation_id, {"group": "candidate"}, headers)

    assert (cleared.status_code, cleared.json()) == (200, {**body, "description": None})
    assert (regrouped.status_code, regrouped.json()) == (
        200,
        {**body, "description": None, "group": "candidate"},
    )
    before = await stored_timestamps(app, operation_id)

    empty = await patch_operation(client, operation_id, {}, headers)

    assert (empty.status_code, empty.json()) == (200, regrouped.json())
    assert await stored_timestamps(app, operation_id) == before

    rejected = await patch_operation(client, operation_id, {"amount": None}, headers)

    assert rejected.status_code == 422, rejected.text
    assert any(
        error["type"] == "string_type" and error["loc"] == ["body", "amount"]
        for error in validation_errors(rejected)
    )


# --- Правило даты при изменении ---


async def test_patch_refuses_to_leave_dated_group_without_date(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Кандидат без даты → `{"group": "planned"}` и купленная → `{"date": null}` — 422 с
    текстовым `detail`; в базе группа и дата прежние."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    candidate_id = await make_operation(app, account_id=account_id, op_group="candidate", date=None)
    purchased_id = await make_operation(
        app, account_id=account_id, op_group="purchased", date=date(2026, 12, 20)
    )

    to_planned = await patch_operation(client, candidate_id, {"group": "planned"}, headers)
    clear_date = await patch_operation(client, purchased_id, {"date": None}, headers)

    assert (to_planned.status_code, to_planned.json()) == (422, DATE_REQUIRED_BODY)
    assert (clear_date.status_code, clear_date.json()) == (422, DATE_REQUIRED_BODY)
    assert await stored_operation(app, candidate_id) == (100, "expense", None, None, "candidate")
    assert await stored_operation(app, purchased_id) == (
        100,
        "expense",
        None,
        date(2026, 12, 20),
        "purchased",
    )


# --- Удаление операции ---


async def test_delete_returns_204_and_repeated_delete_gets_404(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """204 с пустым телом (без `Content-Type`); операция исчезает из списка счёта и из базы,
    остальные на месте; повторный `DELETE` — 404 «Not Found»."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    removed_id = await make_operation(app, account_id=account_id, op_group="purchased")
    kept_id = await make_operation(app, account_id=account_id, op_group="candidate", date=None)

    response = await client.delete(operation_path(removed_id), headers=headers)

    assert response.status_code == 204
    assert response.content == b""
    assert "content-type" not in response.headers
    listing = await client.get(operations_path(account_id), headers=headers)
    assert ids_of(listing.json()) == [kept_id]
    assert await stored_operation(app, removed_id) is None

    repeated = await client.delete(operation_path(removed_id), headers=headers)

    assert repeated.status_code == 404
    assert repeated.json() == NOT_FOUND_BODY


# --- Переходы между группами ---


async def test_transition_moves_candidate_forward_and_rejects_other_moves(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Кандидат → «Запланировано» (без даты получает сегодняшнюю, с датой — сохраняет её),
    запланированная → «Куплено» (дата прежняя); переход через группу, назад и цель вне
    `planned`/`purchased` — 422, операции не изменились."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    undated_id = await make_operation(app, account_id=account_id, op_group="candidate", date=None)
    candidate_id = await make_operation(
        app, account_id=account_id, op_group="candidate", date=date(2026, 12, 25)
    )
    planned_id = await make_operation(
        app, account_id=account_id, op_group="planned", date=date(2026, 12, 25)
    )
    purchased_id = await make_operation(
        app, account_id=account_id, op_group="purchased", date=date(2026, 12, 25)
    )
    # Кандидат, который остаётся кандидатом: для перехода «через группу» и неизвестной цели.
    skipped_id = await make_operation(
        app, account_id=account_id, op_group="candidate", date=date(2026, 12, 25)
    )

    today_before = date.today()
    undated = await transition(client, undated_id, "planned", headers)
    today_after = date.today()
    candidate = await transition(client, candidate_id, "planned", headers)
    planned = await transition(client, planned_id, "purchased", headers)

    assert (undated.status_code, candidate.status_code, planned.status_code) == (200, 200, 200)
    # «Сегодня» — дата сервера: запрос мог попасть на границу суток.
    assert undated.json()["group"] == "planned"
    assert undated.json()["date"] in {today_before.isoformat(), today_after.isoformat()}
    assert (candidate.json()["group"], candidate.json()["date"]) == ("planned", "2026-12-25")
    assert (planned.json()["group"], planned.json()["date"]) == ("purchased", "2026-12-25")

    through = await transition(client, skipped_id, "purchased", headers)
    back = await transition(client, purchased_id, "planned", headers)
    unknown_target = await transition(client, skipped_id, "candidate", headers)

    assert (through.status_code, through.json()) == (422, INVALID_TRANSITION_BODY)
    assert (back.status_code, back.json()) == (422, INVALID_TRANSITION_BODY)
    assert unknown_target.status_code == 422
    assert all(error["loc"] == ["body", "to"] for error in validation_errors(unknown_target))
    # Успешный переход сохранён; недопустимые переходы ничего не изменили.
    assert await stored_operation(app, candidate_id) == (
        100,
        "expense",
        None,
        date(2026, 12, 25),
        "planned",
    )
    assert await stored_operation(app, skipped_id) == (
        100,
        "expense",
        None,
        date(2026, 12, 25),
        "candidate",
    )
    assert await stored_operation(app, purchased_id) == (
        100,
        "expense",
        None,
        date(2026, 12, 25),
        "purchased",
    )


# --- Метки времени операции ---


async def test_created_at_is_utc_and_changes_move_updated_at(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """`created_at` не меняется изменением и переходом (ответ возвращает ту же метку);
    хранимая `updated_at` после каждого успешного изменения и перехода — момент запроса."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    an_hour_ago = datetime.now(UTC) - timedelta(hours=1)
    purchased_id = await make_operation(
        app, account_id=account_id, op_group="purchased", created_at=an_hour_ago
    )
    candidate_id = await make_operation(
        app,
        account_id=account_id,
        op_group="candidate",
        date=None,
        created_at=an_hour_ago,
    )
    async with app_session(app) as session:
        await session.execute(
            update(Operation)
            .where(Operation.id.in_([purchased_id, candidate_id]))
            .values(updated_at=an_hour_ago)
        )
        await session.commit()

    before = datetime.now(UTC)
    changed = await patch_operation(client, purchased_id, {"description": "Продукты"}, headers)
    moved = await transition(client, candidate_id, "planned", headers)
    after = datetime.now(UTC)

    assert (changed.status_code, moved.status_code) == (200, 200), (changed.text, moved.text)
    assert created_at_of(changed.json()) == an_hour_ago
    for operation_id in (purchased_id, candidate_id):
        timestamps = await stored_timestamps(app, operation_id)
        assert timestamps is not None
        created_at, updated_at = timestamps
        assert created_at == an_hour_ago
        assert updated_at.utcoffset() == UTC_OFFSET
        assert before <= updated_at <= after


# --- Маршруты операций требуют токен; порядок проверок; доступ владельца и участника ---

# Пять операций по имени; у операций с телом тело корректное.
OPERATIONS = ["list", "create", "patch", "transition", "delete"]


async def request_operation(
    client: httpx.AsyncClient,
    operation: str,
    *,
    headers: dict[str, str] | None,
    account_id: uuid.UUID | str,
    operation_id: uuid.UUID | str,
) -> httpx.Response:
    """Запрос одной из пяти операций (`headers=None` — без заголовка `Authorization`)."""
    if operation == "list":
        return await client.get(operations_path(account_id), headers=headers)
    if operation == "create":
        return await create_operation(client, account_id, headers)
    if operation == "patch":
        return await patch_operation(
            client, operation_id, {"description": "Новое описание"}, headers
        )
    if operation == "transition":
        return await transition(client, operation_id, "planned", headers)
    return await client.delete(operation_path(operation_id), headers=headers)


async def test_operation_routes_require_a_valid_token(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Без заголовка `Authorization` и с токеном изменённой подписью каждая из пяти операций
    (с корректным телом) отвечает 401 с `WWW-Authenticate: Bearer`, а тело побайтно равно
    ответу `GET /api/me` с тем же заголовком; отклонённые запросы ничего не меняют —
    список счёта и поля операции прежние, новая операция не создана."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    operation_id = await make_operation(app, account_id=account_id, op_group="candidate", date=None)
    headers = bearer_headers(token_for(user_id))
    listing_before = (await client.get(operations_path(account_id), headers=headers)).json()
    cases = rejected_requests(token_for(user_id), user_id)

    for case in ("no-header", "altered-signature"):
        for operation in OPERATIONS:
            response = await request_operation(
                client,
                operation,
                headers=cases[case],
                account_id=account_id,
                operation_id=operation_id,
            )
            reference = await client.get(ME_PATH, headers=cases[case])

            assert response.status_code == 401, (operation, case)
            assert response.headers["www-authenticate"] == "Bearer", (operation, case)
            assert response.content == reference.content, (operation, case)
            assert response.headers["content-type"] == reference.headers["content-type"], (
                operation,
                case,
            )

    listing = await client.get(operations_path(account_id), headers=headers)

    assert listing.json() == listing_before


async def test_operation_checks_run_in_order(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Токен раньше пути и тела; тело раньше поиска операции; видимость раньше правила
    операции; тело больше 64 КиБ — 413 раньше токена; некорректный JSON с заголовком
    `Content-Type: application/json` — 422 независимо от токена, а без заголовка — после
    токена."""
    user_id = await make_user(app)
    stranger_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    operation_id = await make_operation(app, account_id=account_id, op_group="purchased")

    # Токен проверяется раньше данных запроса: не-UUID в пути и тело, не проходящее схему.
    unauthenticated = await patch_operation(client, "not-a-uuid", {"amount": 5})

    assert (unauthenticated.status_code, unauthenticated.json()) == (401, UNAUTHORIZED_BODY)
    assert unauthenticated.headers["www-authenticate"] == "Bearer"

    # Тело проверяется раньше поиска операции: несуществующий идентификатор — 422, не 404.
    invalid_body = await patch_operation(client, uuid.uuid4(), {"amount": "5"}, headers)

    assert invalid_body.status_code == 422, invalid_body.text

    # Видимость проверяется раньше правила операции: посторонний получает 404, а не 422,
    # и купленная операция сохраняет дату.
    hidden = await patch_operation(
        client, operation_id, {"date": None}, bearer_headers(token_for(stranger_id))
    )

    assert (hidden.status_code, hidden.json()) == (404, NOT_FOUND_BODY)
    assert await stored_operation(app, operation_id) == (
        100,
        "expense",
        None,
        date(2026, 12, 20),
        "purchased",
    )

    oversized = {"description": "а" * MAX_REQUEST_BODY_BYTES}
    for has_token in (False, True):
        token_headers = bearer_headers(token_for(user_id)) if has_token else None

        too_large = await create_operation(client, account_id, token_headers, body=oversized)
        not_json = await client.post(
            operations_path(account_id),
            content=NOT_JSON,
            headers={**JSON_CONTENT_TYPE, **(token_headers or {})},
        )
        without_content_type = await client.post(
            operations_path(account_id), content=NOT_JSON, headers=token_headers
        )

        assert (too_large.status_code, too_large.json()) == (
            413,
            {"detail": REQUEST_TOO_LARGE_DETAIL},
        ), (has_token, too_large.text)
        assert not_json.status_code == 422, (has_token, not_json.text)
        assert "json_invalid" in [error["type"] for error in validation_errors(not_json)]
        assert without_content_type.status_code == (422 if has_token else 401), has_token
    assert await operation_count(app, account_id) == 1


async def test_member_has_full_access_to_operations(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Участник счёта проходит все пять маршрутов: список — 200, создание — 201, изменение —
    200, переход — 200, удаление — 204; изменения видны владельцу."""
    owner_id = await make_user(app)
    member_id = await make_user(app)
    account_id = await make_account(app, owner_id=owner_id, name="Семейный")
    await make_member(app, account_id=account_id, user_id=member_id)
    operation_id = await make_operation(app, account_id=account_id, op_group="candidate", date=None)
    owner = bearer_headers(token_for(owner_id))
    member = bearer_headers(token_for(member_id))

    listing = await client.get(operations_path(account_id), headers=member)
    created = await create_operation(client, account_id, member)
    changed = await patch_operation(
        client, operation_id, {"description": "Правка участника"}, member
    )
    moved = await transition(client, operation_id, "planned", member)
    removed = await client.delete(operation_path(uuid.UUID(created.json()["id"])), headers=member)

    assert (listing.status_code, created.status_code, changed.status_code) == (200, 201, 200)
    assert (moved.status_code, removed.status_code) == (200, 204)
    assert (changed.json()["description"], moved.json()["group"]) == ("Правка участника", "planned")
    owner_listing = await client.get(operations_path(account_id), headers=owner)

    assert ids_of(owner_listing.json()) == [operation_id]
    assert owner_listing.json()[0] == moved.json()


async def test_stranger_gets_indistinguishable_404(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Посторонний на всех пяти маршрутах получает 404 «Not Found» — одинаковый для
    существующих и случайных идентификаторов по статусу, телу и `Content-Type`; операция и
    список счёта не изменились."""
    owner_id = await make_user(app)
    stranger_id = await make_user(app)
    account_id = await make_account(app, owner_id=owner_id, name="Семейный")
    operation_id = await make_operation(app, account_id=account_id, op_group="candidate", date=None)
    owner = bearer_headers(token_for(owner_id))
    listing_before = (await client.get(operations_path(account_id), headers=owner)).json()
    stranger = bearer_headers(token_for(stranger_id))

    for operation in OPERATIONS:
        existing = await request_operation(
            client,
            operation,
            headers=stranger,
            account_id=account_id,
            operation_id=operation_id,
        )
        missing = await request_operation(
            client,
            operation,
            headers=stranger,
            account_id=uuid.uuid4(),
            operation_id=uuid.uuid4(),
        )

        assert (existing.status_code, existing.json()) == (404, NOT_FOUND_BODY), operation
        assert (missing.status_code, missing.json()) == (404, NOT_FOUND_BODY), operation
        assert (
            existing.headers["content-type"]
            == missing.headers["content-type"]
            == ("application/json")
        ), operation

    assert await stored_operation(app, operation_id) == (100, "expense", None, None, "candidate")
    listing = await client.get(operations_path(account_id), headers=owner)

    assert listing.json() == listing_before


# --- Идентификаторы в пути — UUID ---


async def test_non_uuid_identifiers_are_rejected_identically(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Не-UUID в пути — 422 со стандартным списком и ошибкой `uuid_parsing` по расположению
    `path`, `account_id` или `path`, `operation_id`; ответ одинаков для любых пользователей."""
    first_id = await make_user(app)
    second_id = await make_user(app)

    async def send(user_id: uuid.UUID) -> list[httpx.Response]:
        headers = bearer_headers(token_for(user_id))
        return [
            await client.get(operations_path("not-a-uuid"), headers=headers),
            await patch_operation(client, "not-a-uuid", {"description": "Новое"}, headers),
            await client.delete(operation_path("not-a-uuid"), headers=headers),
        ]

    first, second = await send(first_id), await send(second_id)

    for response, location in zip(
        first,
        (["path", "account_id"], ["path", "operation_id"], ["path", "operation_id"]),
        strict=True,
    ):
        assert response.status_code == 422, response.text
        (error,) = validation_errors(response)
        assert (error["type"], error["loc"]) == ("uuid_parsing", location)
    for one, another in zip(first, second, strict=True):
        assert (one.status_code, one.headers, one.content) == (
            another.status_code,
            another.headers,
            another.content,
        )
