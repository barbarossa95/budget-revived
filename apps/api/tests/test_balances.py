"""Тесты балансов счёта `/api/accounts/{account_id}/balances` — по одному сосредоточенному
тесту на требование: расчёт баланса и прогноза; доступ владельца, участника и посторонних."""

import uuid
from datetime import date

import httpx
from fastapi import FastAPI

from tests.accounts import NOT_FOUND_BODY, make_account
from tests.operations import balances_path, make_operation, transition_path
from tests.sharing import make_member
from tests.telegram import bearer_headers, make_user, token_for


async def test_balances_sum_purchased_and_planned_and_ignore_candidates(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Без операций — ровно `{"balance": "0.00", "projected_balance": "0.00"}`. Баланс —
    доходы минус расходы по купленным, прогноз — с учётом запланированных, кандидаты не
    считаются; после перехода запланированного расхода в купленные баланс уменьшается, а
    прогноз не меняется."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    empty_id = await make_account(app, owner_id=user_id, name="Пустой")
    account_id = await make_account(app, owner_id=user_id, name="Наличные")

    empty = await client.get(balances_path(empty_id), headers=headers)

    assert (empty.status_code, empty.json()) == (
        200,
        {"balance": "0.00", "projected_balance": "0.00"},
    )

    await make_operation(app, account_id=account_id, op_group="purchased", amount_minor=10010)
    await make_operation(
        app, account_id=account_id, op_group="purchased", type="income", amount_minor=5000
    )
    planned_expense_id = await make_operation(
        app,
        account_id=account_id,
        op_group="planned",
        amount_minor=60020,
        date=date(2026, 12, 25),
    )
    await make_operation(
        app,
        account_id=account_id,
        op_group="planned",
        type="income",
        amount_minor=1000,
        date=date(2026, 12, 25),
    )
    await make_operation(
        app, account_id=account_id, op_group="candidate", amount_minor=99999, date=None
    )

    mixed = await client.get(balances_path(account_id), headers=headers)

    assert (mixed.status_code, mixed.json()) == (
        200,
        {"balance": "-50.10", "projected_balance": "-640.30"},
    )

    moved = await client.post(
        transition_path(planned_expense_id), json={"to": "purchased"}, headers=headers
    )
    after = await client.get(balances_path(account_id), headers=headers)

    assert moved.status_code == 200, moved.text
    assert after.json() == {"balance": "-650.30", "projected_balance": "-640.30"}


async def test_balances_are_available_to_owner_and_member_and_hidden_from_others(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Участник получает то же тело, что владелец; посторонний для существующего и случайного
    идентификатора счёта — одинаковые 404 «Not Found»; не-UUID — 422; без токена — 401."""
    owner_id = await make_user(app)
    member_id = await make_user(app)
    stranger_id = await make_user(app)
    account_id = await make_account(app, owner_id=owner_id, name="Семейный")
    await make_member(app, account_id=account_id, user_id=member_id)
    await make_operation(app, account_id=account_id, op_group="purchased", amount_minor=123456)
    stranger = bearer_headers(token_for(stranger_id))

    owner = await client.get(balances_path(account_id), headers=bearer_headers(token_for(owner_id)))
    member = await client.get(
        balances_path(account_id), headers=bearer_headers(token_for(member_id))
    )
    hidden = await client.get(balances_path(account_id), headers=stranger)
    missing = await client.get(balances_path(uuid.uuid4()), headers=stranger)
    not_uuid = await client.get(balances_path("not-a-uuid"), headers=stranger)
    anonymous = await client.get(balances_path(account_id))

    assert (owner.status_code, owner.json()) == (
        200,
        {"balance": "-1234.56", "projected_balance": "-1234.56"},
    )
    assert (member.status_code, member.content) == (200, owner.content)
    assert (hidden.status_code, hidden.json()) == (404, NOT_FOUND_BODY)
    assert (missing.status_code, missing.content) == (404, hidden.content)
    assert hidden.headers["content-type"] == missing.headers["content-type"]
    assert not_uuid.status_code == 422
    assert anonymous.status_code == 401
    assert anonymous.headers["www-authenticate"] == "Bearer"
