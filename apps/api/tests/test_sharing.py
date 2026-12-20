"""Тесты маршрутов совместного доступа — сценарии требований способности
`account-sharing`: приглашения (создание, токен, срок, предел, список, отзыв),
присоединение по токену, участники счёта, права доступа, порядок проверок,
неразглашение токена и каскадное удаление счёта."""

import asyncio
import logging
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, update

from app.core.request_limits import MAX_REQUEST_BODY_BYTES, REQUEST_TOO_LARGE_DETAIL
from app.models.account import AccountShare
from app.models.account_invite import (
    MAX_ACTIVE_INVITES_PER_ACCOUNT,
    AccountInvite,
    find_active_invite,
    generate_invite_token,
    hash_invite_token,
)
from app.models.user import User
from tests.accounts import ACCOUNTS_PATH, NOT_FOUND_BODY, account_path, make_account
from tests.helpers import UTC_OFFSET, Api, app_session, rendered_log
from tests.sharing import (
    FORBIDDEN_BODY,
    JOIN_PATH,
    invite_path,
    invites_path,
    make_invite,
    make_member,
    member_path,
    members_path,
)
from tests.telegram import bearer_headers, make_user, rejected_requests, token_for

# Тела ответов — ровно эти поля.
CREATED_FIELDS = {"id", "token", "expires_at", "created_at"}
LISTED_INVITE_FIELDS = {"id", "created_at", "expires_at"}
MEMBER_FIELDS = {"user_id", "name", "role", "joined_at"}
TOO_MANY_INVITES_BODY = {"detail": "Слишком много активных приглашений"}
OWN_ACCOUNT_BODY = {"detail": "Вы владелец этого счёта"}
OWNER_NOT_REMOVABLE_BODY = {"detail": "Владелец счёта не может быть удалён из участников"}
UNAUTHORIZED_BODY = {"detail": "Недействительный или просроченный токен"}
ME_PATH = "/api/me"
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")


def moment_of(body: dict[str, Any], field: str) -> datetime:
    """Метка из тела ответа, разобранная как дата ISO 8601."""
    return datetime.fromisoformat(str(body[field]))


async def listed_invite_ids(
    client: httpx.AsyncClient, headers: dict[str, str], account_id: uuid.UUID
) -> list[str]:
    """Идентификаторы активных приглашений счёта — из `GET …/invites`."""
    response = await client.get(invites_path(account_id), headers=headers)
    assert response.status_code == 200, response.text
    return [str(item["id"]) for item in response.json()]


async def listed_account_ids(client: httpx.AsyncClient, headers: dict[str, str]) -> list[str]:
    """Идентификаторы счетов пользователя — из `GET /api/accounts`."""
    response = await client.get(ACCOUNTS_PATH, headers=headers)
    assert response.status_code == 200, response.text
    return [str(item["id"]) for item in response.json()]


async def member_user_ids(
    client: httpx.AsyncClient, headers: dict[str, str], account_id: uuid.UUID
) -> list[str]:
    """Идентификаторы пользователей — из `GET …/members`, в порядке ответа."""
    response = await client.get(members_path(account_id), headers=headers)
    assert response.status_code == 200, response.text
    return [str(item["user_id"]) for item in response.json()]


async def stored_invite_row(app: FastAPI, invite_id: uuid.UUID) -> tuple[Any, ...] | None:
    """Все колонки строки приглашения из базы — `SELECT` в новом сеансе (или `None`)."""
    async with app_session(app) as session:
        row = (
            await session.execute(
                select(AccountInvite.__table__).where(AccountInvite.id == invite_id)
            )
        ).first()
    return tuple(row) if row is not None else None


@dataclass(frozen=True)
class Cast:
    """Владелец счёта, его участник и посторонний пользователь: счёт, идентификаторы
    трёх пользователей и заголовки их запросов."""

    account_id: uuid.UUID
    owner_id: uuid.UUID
    member_id: uuid.UUID
    outsider_id: uuid.UUID
    owner: dict[str, str]
    member: dict[str, str]
    outsider: dict[str, str]


async def sharing(app: FastAPI, name: str = "Семейный") -> Cast:
    """Счёт с одним участником и три пользователя — владелец, участник, посторонний."""
    owner_id, member_id, outsider_id = (
        await make_user(app),
        await make_user(app),
        await make_user(app),
    )
    account_id = await make_account(app, owner_id=owner_id, name=name)
    await make_member(app, account_id=account_id, user_id=member_id)
    return Cast(
        account_id,
        owner_id,
        member_id,
        outsider_id,
        bearer_headers(token_for(owner_id)),
        bearer_headers(token_for(member_id)),
        bearer_headers(token_for(outsider_id)),
    )


# --- Создание приглашения; токен; срок ---


async def test_owner_creates_invite_and_only_its_hash_is_stored(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Владелец создаёт приглашение», «Приглашение принадлежит одному счёту»,
    «Алфавит и длина», «Семь суток по умолчанию», «В строке приглашения нет токена»,
    «В списке приглашений нет токенов» и «Нет приглашений»: 201 ровно с полями `id`,
    `token`, `expires_at`, `created_at`; токен — 43 символа URL-алфавита; срок — семь
    суток; приглашение входит в список только своего счёта; в базе — хеш токена."""
    owner_id = await make_user(app)
    account_id = await make_account(app, owner_id=owner_id, name="Семейный")
    other_id = await make_account(app, owner_id=owner_id, name="Личный")
    headers = bearer_headers(token_for(owner_id))
    before = datetime.now(UTC)

    response = await client.post(invites_path(account_id), headers=headers)

    after = datetime.now(UTC)
    assert response.status_code == 201, response.text
    created = response.json()
    assert set(created) == CREATED_FIELDS
    token = created["token"]
    assert TOKEN_PATTERN.fullmatch(token)
    assert before <= moment_of(created, "created_at") <= after
    assert moment_of(created, "created_at").utcoffset() == UTC_OFFSET
    assert (moment_of(created, "expires_at") - moment_of(created, "created_at")) == timedelta(
        seconds=604800
    )

    listing = await client.get(invites_path(account_id), headers=headers)
    assert listing.status_code == 200
    assert [item["id"] for item in listing.json()] == [created["id"]]
    assert set(listing.json()[0]) == LISTED_INVITE_FIELDS
    assert token not in listing.text
    # Приглашение принадлежит одному счёту; у счёта без приглашений список пуст.
    other_listing = await client.get(invites_path(other_id), headers=headers)
    assert other_listing.status_code == 200
    assert other_listing.json() == []

    row = await stored_invite_row(app, uuid.UUID(created["id"]))
    assert row is not None
    assert token not in row
    assert hash_invite_token(token) in row


async def test_invite_expires_after_configured_period(api: Api) -> None:
    """Сценарий «Срок настроен иначе»: срок приглашения задаёт настройка сервиса."""
    async with api(invite_expires_seconds=3600) as (app, client):
        owner_id = await make_user(app)
        account_id = await make_account(app, owner_id=owner_id)

        response = await client.post(
            invites_path(account_id), headers=bearer_headers(token_for(owner_id))
        )

    assert response.status_code == 201, response.text
    created = response.json()
    assert moment_of(created, "expires_at") - moment_of(created, "created_at") == timedelta(
        seconds=3600
    )


# --- Список активных приглашений; предел ---


async def test_list_contains_only_active_invites_in_creation_order(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Порядок списка», «Отозванные не входят в список» и «Истёкшие не входят
    в список»: активные приглашения идут по возрастанию времени создания, а отозванное и
    истёкшее (созданные раньше всех) в список не входят."""
    owner_id = await make_user(app)
    account_id = await make_account(app, owner_id=owner_id)
    headers = bearer_headers(token_for(owner_id))
    base = datetime.now(UTC) - timedelta(days=2)
    expired, _ = await make_invite(
        app,
        account_id=account_id,
        created_by=owner_id,
        created_at=base,
        expires_at=base + timedelta(days=1),
    )
    older, _ = await make_invite(
        app, account_id=account_id, created_by=owner_id, created_at=base + timedelta(hours=1)
    )
    revoked, _ = await make_invite(
        app,
        account_id=account_id,
        created_by=owner_id,
        created_at=base + timedelta(hours=2),
        revoked_at=base + timedelta(hours=3),
    )
    newer, _ = await make_invite(
        app, account_id=account_id, created_by=owner_id, created_at=base + timedelta(hours=3)
    )

    response = await client.get(invites_path(account_id), headers=headers)

    assert response.status_code == 200
    listed = [str(item["id"]) for item in response.json()]
    assert listed == [str(older), str(newer)]
    assert {str(expired), str(revoked)}.isdisjoint(listed)


async def test_twenty_first_active_invite_is_rejected_but_expired_rows_do_not_count(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Двадцать первое приглашение»: при 20 активных приглашениях создание
    отвечает 409 с пояснением, не создавая приглашения; истёкшая строка предел не держит."""
    owner_id = await make_user(app)
    full_id = await make_account(app, owner_id=owner_id, name="Полный")
    nearly_full_id = await make_account(app, owner_id=owner_id, name="Почти полный")
    headers = bearer_headers(token_for(owner_id))
    for _ in range(MAX_ACTIVE_INVITES_PER_ACCOUNT):
        await make_invite(app, account_id=full_id, created_by=owner_id)
    a_day_ago = datetime.now(UTC) - timedelta(days=1)
    for _ in range(MAX_ACTIVE_INVITES_PER_ACCOUNT - 1):
        await make_invite(app, account_id=nearly_full_id, created_by=owner_id)
    await make_invite(
        app,
        account_id=nearly_full_id,
        created_by=owner_id,
        created_at=a_day_ago,
        expires_at=a_day_ago + timedelta(hours=1),
    )

    rejected = await client.post(invites_path(full_id), headers=headers)
    created = await client.post(invites_path(nearly_full_id), headers=headers)

    assert rejected.status_code == 409, rejected.text
    assert rejected.json() == TOO_MANY_INVITES_BODY
    still_listed = await listed_invite_ids(client, headers, full_id)
    assert len(still_listed) == MAX_ACTIVE_INVITES_PER_ACCOUNT
    assert created.status_code == 201, created.text


# --- Приглашениями управляет только владелец ---


async def test_invites_are_managed_by_the_owner_only(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Участник» и «Чужой и несуществующий счёт»: участнику создание и список
    приглашений отвечают 403 `{"detail": "Forbidden"}`, список не меняется; постороннему —
    404 `{"detail": "Not Found"}` и для чужого, и для несуществующего счёта, ответы
    неотличимы, приглашение не создано."""
    people = await sharing(app)
    invite_id, _ = await make_invite(app, account_id=people.account_id, created_by=people.owner_id)

    forbidden = [
        await client.post(invites_path(people.account_id), headers=people.member),
        await client.get(invites_path(people.account_id), headers=people.member),
    ]
    missing = await client.post(invites_path(uuid.uuid4()), headers=people.outsider)
    foreign = [
        await client.post(invites_path(people.account_id), headers=people.outsider),
        await client.get(invites_path(people.account_id), headers=people.outsider),
    ]

    for response in forbidden:
        assert response.status_code == 403, response.text
        assert response.json() == FORBIDDEN_BODY
        assert "www-authenticate" not in response.headers
    for response in (missing, *foreign):
        assert response.status_code == 404, response.text
        assert response.json() == NOT_FOUND_BODY
        assert (response.content, response.headers["content-type"]) == (
            missing.content,
            missing.headers["content-type"],
        )
    assert await listed_invite_ids(client, people.owner, people.account_id) == [str(invite_id)]


# --- Отзыв приглашения ---


async def test_revoked_invite_disappears_and_frees_a_slot(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Отзыв», «Повторный отзыв» и «После отзыва место освобождается»: отзыв
    отвечает 204 с пустым телом, приглашение исчезает из списка, счёт и участники не
    меняются; повторный отзыв, отзыв истёкшего и чужого приглашения — 404; после отзыва
    создание проходит там, где до него отвечало 409. Участнику отзыв отвечает 403,
    постороннему — 404."""
    people = await sharing(app)
    own_id, _ = await make_invite(app, account_id=people.account_id, created_by=people.owner_id)
    for _ in range(MAX_ACTIVE_INVITES_PER_ACCOUNT - 1):
        await make_invite(app, account_id=people.account_id, created_by=people.owner_id)
    other_account_id = await make_account(app, owner_id=people.owner_id, name="Личный")
    foreign_id, _ = await make_invite(app, account_id=other_account_id, created_by=people.owner_id)
    a_day_ago = datetime.now(UTC) - timedelta(days=1)
    expired_id, _ = await make_invite(
        app,
        account_id=people.account_id,
        created_by=people.owner_id,
        created_at=a_day_ago,
        expires_at=a_day_ago + timedelta(hours=1),
    )
    members_before = await member_user_ids(client, people.owner, people.account_id)
    assert (
        await client.post(invites_path(people.account_id), headers=people.owner)
    ).status_code == 409

    revoked = await client.delete(invite_path(people.account_id, own_id), headers=people.owner)

    assert revoked.status_code == 204, revoked.text
    assert revoked.content == b""
    assert "content-type" not in revoked.headers
    assert str(own_id) not in await listed_invite_ids(client, people.owner, people.account_id)
    assert await member_user_ids(client, people.owner, people.account_id) == members_before
    assert str(people.account_id) in await listed_account_ids(client, people.owner)

    rejected = [
        await client.delete(invite_path(people.account_id, own_id), headers=people.owner),
        await client.delete(invite_path(people.account_id, expired_id), headers=people.owner),
        await client.delete(invite_path(people.account_id, foreign_id), headers=people.owner),
        await client.delete(invite_path(uuid.uuid4(), own_id), headers=people.outsider),
    ]
    forbidden = await client.delete(invite_path(people.account_id, own_id), headers=people.member)

    for response in rejected:
        assert response.status_code == 404, response.text
        assert response.json() == NOT_FOUND_BODY
    assert forbidden.status_code == 403, forbidden.text
    assert forbidden.json() == FORBIDDEN_BODY
    # Чужое приглашение осталось в списке своего счёта.
    assert str(foreign_id) in await listed_invite_ids(client, people.owner, other_account_id)

    created = await client.post(invites_path(people.account_id), headers=people.owner)

    assert created.status_code == 201, created.text
    assert len(await listed_invite_ids(client, people.owner, people.account_id)) == (
        MAX_ACTIVE_INVITES_PER_ACCOUNT
    )


# --- Присоединение по приглашению ---

ACCOUNT_FIELDS = {"id", "name", "role", "created_at"}


async def join(
    client: httpx.AsyncClient, token_value: str, headers: dict[str, str]
) -> httpx.Response:
    """`POST /api/invites/join` с токеном приглашения в теле."""
    return await client.post(JOIN_PATH, json={"token": token_value}, headers=headers)


async def test_user_joins_by_token_and_joining_is_idempotent(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Присоединение», «Счёт появляется в списке пользователя», «Участник снова
    переходит по ссылке», «Два одновременных присоединения», «Двое по одной ссылке» и
    «Токена нет в адресе запроса»: 200 ровно с полями счёта и `role` `member`; пользователь
    входит в список участников; повторное и одновременные присоединения дают тот же ответ
    и не меняют список (включая `joined_at`); по одной ссылке присоединяются двое; токен
    идёт только в теле — адрес запроса ровно `/api/invites/join`."""
    owner_id, first_id, second_id = await make_user(app), await make_user(app), await make_user(app)
    account_id = await make_account(app, owner_id=owner_id, name="Семейный")
    _, token_value = await make_invite(app, account_id=account_id, created_by=owner_id)
    first = bearer_headers(token_for(first_id))
    second = bearer_headers(token_for(second_id))

    joined = await join(client, token_value, first)

    assert joined.status_code == 200, joined.text
    body = joined.json()
    assert set(body) == ACCOUNT_FIELDS
    assert (body["id"], body["name"], body["role"]) == (str(account_id), "Семейный", "member")
    assert joined.request.url.path == JOIN_PATH
    assert token_value not in str(joined.request.url)
    assert await listed_account_ids(client, first) == [str(account_id)]
    members_before = (await client.get(members_path(account_id), headers=first)).json()
    assert [item["user_id"] for item in members_before] == [str(owner_id), str(first_id)]

    again = await join(client, token_value, first)
    simultaneous = await asyncio.gather(
        join(client, token_value, second), join(client, token_value, second)
    )
    listing = await client.get(members_path(account_id), headers=second)

    assert again.status_code == 200 and again.json() == body
    for response in simultaneous:
        assert response.status_code == 200, response.text
        assert response.json() == body
    members = listing.json()
    assert [item["user_id"] for item in members] == [str(owner_id), str(first_id), str(second_id)]
    assert members[:2] == members_before


async def test_different_invites_lead_to_their_own_accounts(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Хеши разных приглашений различны»: каждый токен приводит своего
    пользователя к тому счёту, для которого создано приглашение."""
    owner_id = await make_user(app)
    first_account = await make_account(app, owner_id=owner_id, name="Первый")
    second_account = await make_account(app, owner_id=owner_id, name="Второй")
    _, first_token = await make_invite(app, account_id=first_account, created_by=owner_id)
    _, second_token = await make_invite(app, account_id=second_account, created_by=owner_id)
    first_id, second_id = await make_user(app), await make_user(app)

    joined_first = await join(client, first_token, bearer_headers(token_for(first_id)))
    joined_second = await join(client, second_token, bearer_headers(token_for(second_id)))

    assert (joined_first.json()["id"], joined_second.json()["id"]) == (
        str(first_account),
        str(second_account),
    )


async def test_owner_joining_their_own_account_gets_409(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Владелец открывает свою ссылку»: 409 с пояснением; список участников не
    изменился, приглашение осталось действующим — по нему присоединяется другой."""
    owner_id, other_id = await make_user(app), await make_user(app)
    account_id = await make_account(app, owner_id=owner_id)
    invite_id, token_value = await make_invite(app, account_id=account_id, created_by=owner_id)
    owner = bearer_headers(token_for(owner_id))

    response = await join(client, token_value, owner)

    assert response.status_code == 409, response.text
    assert response.json() == OWN_ACCOUNT_BODY
    assert await member_user_ids(client, owner, account_id) == [str(owner_id)]
    assert str(invite_id) in await listed_invite_ids(client, owner, account_id)
    assert (await join(client, token_value, bearer_headers(token_for(other_id)))).status_code == 200


async def test_unknown_revoked_and_expired_tokens_get_indistinguishable_404(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Неизвестный токен», «Присоединение после отзыва», «Присоединение по
    истёкшему приглашению» и «Ответы неотличимы»: 404 `{"detail": "Not Found"}` для всех
    трёх негодных токенов, ответы совпадают по статусу, заголовкам и телу; пользователь
    не стал участником."""
    owner_id, user_id = await make_user(app), await make_user(app)
    account_id = await make_account(app, owner_id=owner_id)
    owner, user = bearer_headers(token_for(owner_id)), bearer_headers(token_for(user_id))
    revoked_id, revoked_token = await make_invite(app, account_id=account_id, created_by=owner_id)
    assert (
        await client.delete(invite_path(account_id, revoked_id), headers=owner)
    ).status_code == 204
    _, expired_token = await make_invite(
        app,
        account_id=account_id,
        created_by=owner_id,
        expires_at=datetime.now(UTC) - timedelta(minutes=1),
    )

    responses = [
        await join(client, generate_invite_token(), user),
        await join(client, revoked_token, user),
        await join(client, expired_token, user),
    ]

    for response in responses:
        assert response.status_code == 404, response.text
        assert response.json() == NOT_FOUND_BODY
        assert (response.content, response.headers) == (
            responses[0].content,
            responses[0].headers,
        )
    assert await member_user_ids(client, owner, account_id) == [str(owner_id)]


async def test_join_body_must_carry_a_string_token_of_bounded_length(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Токен отсутствует или не строка» и «Токен слишком длинный», плюс предел
    тела: без токена и с токеном длиннее 128 символов — 422 со стандартным списком в
    `detail`, пользователь не участник; тело больше 64 КиБ — 413 в проектной форме."""
    owner_id, user_id = await make_user(app), await make_user(app)
    account_id = await make_account(app, owner_id=owner_id)
    await make_invite(app, account_id=account_id, created_by=owner_id)
    user = bearer_headers(token_for(user_id))

    missing = await client.post(JOIN_PATH, json={}, headers=user)
    too_long = await join(client, "a" * 129, user)
    oversized = await client.post(
        JOIN_PATH, json={"token": "a" * MAX_REQUEST_BODY_BYTES}, headers=user
    )

    for response in (missing, too_long):
        assert response.status_code == 422, response.text
        assert isinstance(response.json()["detail"], list)
    assert oversized.status_code == 413, oversized.text
    assert oversized.json() == {"detail": REQUEST_TOO_LARGE_DETAIL}
    assert await listed_account_ids(client, user) == []


# --- Участники счёта ---


async def test_members_are_listed_owner_first_for_owner_and_members(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Владелец и участники», «Владелец — первый», «Имя участника актуально»,
    «Участник видит список» и «Посторонний пользователь»: владелец первым с `role`
    `owner` и `joined_at` счёта, далее участники по времени присоединения; каждый элемент
    ровно с полями `user_id`, `name`, `role`, `joined_at`; имя — текущее; участник
    получает тот же список, постороннему — 404 (и для несуществующего счёта — тот же)."""
    owner_id, member_id, late_id, outsider_id = (
        await make_user(app),
        await make_user(app),
        await make_user(app),
        await make_user(app),
    )
    an_hour_ago = datetime.now(UTC) - timedelta(hours=1)
    joined = datetime.now(UTC) - timedelta(minutes=30)
    account_id = await make_account(app, owner_id=owner_id, created_at=an_hour_ago)
    # Присоединились в обратном порядке: позже присоединившийся вставлен первым.
    await make_member(
        app, account_id=account_id, user_id=late_id, created_at=joined + timedelta(minutes=5)
    )
    await make_member(app, account_id=account_id, user_id=member_id, created_at=joined)
    async with app_session(app) as session:
        await session.execute(update(User).where(User.id == member_id).values(name="Новое имя"))
        await session.commit()

    response = await client.get(
        members_path(account_id), headers=bearer_headers(token_for(owner_id))
    )
    as_member = await client.get(
        members_path(account_id), headers=bearer_headers(token_for(member_id))
    )
    outsider = bearer_headers(token_for(outsider_id))
    missing = await client.get(members_path(uuid.uuid4()), headers=outsider)
    foreign = await client.get(members_path(account_id), headers=outsider)

    assert response.status_code == 200, response.text
    body = response.json()
    assert all(set(item) == MEMBER_FIELDS for item in body)
    assert [item["role"] for item in body] == ["owner", "member", "member"]
    assert [item["user_id"] for item in body] == [str(owner_id), str(member_id), str(late_id)]
    assert moment_of(body[0], "joined_at") == an_hour_ago
    assert [moment_of(item, "joined_at") for item in body[1:]] == [
        joined,
        joined + timedelta(minutes=5),
    ]
    assert moment_of(body[0], "joined_at") < moment_of(body[1], "joined_at")
    assert next(item["name"] for item in body if item["user_id"] == str(member_id)) == "Новое имя"
    assert as_member.status_code == 200
    assert as_member.content == response.content
    for refused in (missing, foreign):
        assert refused.status_code == 404, refused.text
        assert refused.json() == NOT_FOUND_BODY
    assert (missing.content, missing.headers["content-type"]) == (
        foreign.content,
        foreign.headers["content-type"],
    )


async def test_removing_member_revokes_invites_and_cuts_access(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Удаление», «Приглашения отозваны», «После удаления участника прежние
    ссылки не действуют» и «После удаления»: удаление отвечает 204 с пустым телом; все
    действующие приглашения счёта отозваны — список пуст, присоединение по каждому
    прежнему токену даёт 404 (в том числе от имени удалённого); удалённый сразу теряет
    доступ: счёта нет в его списке, а маршруты счёта отвечают ему 404."""
    people = await sharing(app)
    first_invite, first_token = await make_invite(
        app, account_id=people.account_id, created_by=people.owner_id
    )
    second_invite, second_token = await make_invite(
        app, account_id=people.account_id, created_by=people.owner_id
    )
    assert {str(first_invite), str(second_invite)} == set(
        await listed_invite_ids(client, people.owner, people.account_id)
    )

    response = await client.delete(
        member_path(people.account_id, people.member_id), headers=people.owner
    )

    assert response.status_code == 204, response.text
    assert response.content == b""
    assert "content-type" not in response.headers
    assert await member_user_ids(client, people.owner, people.account_id) == [str(people.owner_id)]
    listing = await client.get(invites_path(people.account_id), headers=people.owner)
    assert listing.status_code == 200
    assert listing.json() == []
    for old_token in (first_token, second_token):
        for headers in (people.member, people.outsider):
            refused = await join(client, old_token, headers)
            assert refused.status_code == 404, refused.text
            assert refused.json() == NOT_FOUND_BODY
    assert str(people.account_id) not in await listed_account_ids(client, people.member)
    lost_access = [
        await client.get(members_path(people.account_id), headers=people.member),
        await client.get(invites_path(people.account_id), headers=people.member),
        await client.patch(
            account_path(people.account_id), json={"name": "Чужое"}, headers=people.member
        ),
        await client.delete(account_path(people.account_id), headers=people.member),
    ]
    for refused in lost_access:
        assert refused.status_code == 404, refused.text
        assert refused.json() == NOT_FOUND_BODY


async def test_refused_member_removal_leaves_members_and_invites_untouched(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Владелец», «Участник другого счёта», «Участник удаляет участника»,
    «Посторонний пользователь» и «Повторное удаление»: удаление владельца — 422 с
    пояснением, не участника — 404, участнику — 403, постороннему — 404; состав участников
    и активные приглашения при отказах не меняются (неудаление приглашения не отзывает)."""
    people = await sharing(app)
    other_account_id = await make_account(app, owner_id=people.owner_id, name="Личный")
    elsewhere_id, second_member_id, nobody_id = (
        await make_user(app),
        await make_user(app),
        await make_user(app),
    )
    await make_member(app, account_id=other_account_id, user_id=elsewhere_id)
    await make_member(app, account_id=people.account_id, user_id=second_member_id)
    invite_id, _ = await make_invite(app, account_id=people.account_id, created_by=people.owner_id)

    owner_attempt = await client.delete(
        member_path(people.account_id, people.owner_id), headers=people.owner
    )
    refusals = [
        await client.delete(member_path(people.account_id, nobody_id), headers=people.owner),
        await client.delete(member_path(people.account_id, elsewhere_id), headers=people.owner),
        await client.delete(
            member_path(people.account_id, second_member_id), headers=people.member
        ),
        await client.delete(
            member_path(people.account_id, people.member_id), headers=people.member
        ),
        await client.delete(
            member_path(people.account_id, people.member_id), headers=people.outsider
        ),
        await client.delete(member_path(uuid.uuid4(), people.member_id), headers=people.outsider),
    ]

    assert owner_attempt.status_code == 422, owner_attempt.text
    assert owner_attempt.json() == OWNER_NOT_REMOVABLE_BODY
    assert [response.status_code for response in refusals] == [404, 404, 403, 403, 404, 404]
    for response in (refusals[2], refusals[3]):
        assert response.json() == FORBIDDEN_BODY
    for response in (refusals[0], refusals[1], refusals[4], refusals[5]):
        assert response.json() == NOT_FOUND_BODY
    assert await member_user_ids(client, people.owner, people.account_id) == [
        str(people.owner_id),
        str(people.member_id),
        str(second_member_id),
    ]
    assert await member_user_ids(client, people.owner, other_account_id) == [
        str(people.owner_id),
        str(elsewhere_id),
    ]
    assert await listed_invite_ids(client, people.owner, people.account_id) == [str(invite_id)]

    removed = await client.delete(
        member_path(people.account_id, second_member_id), headers=people.owner
    )
    repeated = await client.delete(
        member_path(people.account_id, second_member_id), headers=people.owner
    )

    assert removed.status_code == 204, removed.text
    assert repeated.status_code == 404
    assert repeated.json() == NOT_FOUND_BODY


async def test_join_that_read_the_invite_before_removal_does_not_restore_membership(
    app: FastAPI, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Гонка удаления участника с присоединением (риск в design.md): присоединение читает
    приглашение, затем владелец удаляет пользователя (204, приглашения счёта отозваны), и
    только после этого присоединение доходит до записи. Удаление не обогнано: ответ —
    404, пользователь не участник, счёта нет в его списке, приглашение отозвано."""
    owner_id, member_id = await make_user(app), await make_user(app)
    account_id = await make_account(app, owner_id=owner_id, name="Семейный")
    _, token_value = await make_invite(app, account_id=account_id, created_by=owner_id)
    owner = bearer_headers(token_for(owner_id))
    member = bearer_headers(token_for(member_id))
    assert (await join(client, token_value, member)).status_code == 200
    interleaved = False

    async def read_then_remove(session: Any, *, token_hash: str, now: datetime) -> Any:
        """Поиск приглашения в присоединении: прочитав приглашение, первый поиск пропускает
        вперёд удаление участника владельцем — то же окно «чтение до удаления, запись
        после», что и при настоящей гонке."""
        nonlocal interleaved
        invite = await find_active_invite(session, token_hash=token_hash, now=now)
        if not interleaved:
            removed = await client.delete(member_path(account_id, member_id), headers=owner)
            assert removed.status_code == 204, removed.text
            interleaved = True
        return invite

    # Маршрут ищет приглашение по имени своего модуля — подменяется именно оно.
    monkeypatch.setattr("app.api.sharing.find_active_invite", read_then_remove)
    racing = await join(client, token_value, member)

    assert interleaved
    assert racing.status_code == 404, racing.text
    assert racing.json() == NOT_FOUND_BODY
    assert await member_user_ids(client, owner, account_id) == [str(owner_id)]
    assert await listed_invite_ids(client, owner, account_id) == []
    assert str(account_id) not in await listed_account_ids(client, member)


# --- Защита маршрутов; порядок проверок ---

# Шесть операций совместного доступа.
SHARING_OPERATIONS = [
    "create-invite",
    "list-invites",
    "revoke-invite",
    "list-members",
    "remove-member",
    "join",
]


async def request_operation(
    client: httpx.AsyncClient,
    operation: str,
    *,
    headers: dict[str, str] | None,
    account_id: uuid.UUID,
    invite_id: uuid.UUID,
    user_id: uuid.UUID,
    token_value: str,
) -> httpx.Response:
    """Запрос операции совместного доступа; тело у присоединения — корректное,
    `headers=None` — запрос без заголовка `Authorization`."""
    if operation == "create-invite":
        return await client.post(invites_path(account_id), headers=headers)
    if operation == "list-invites":
        return await client.get(invites_path(account_id), headers=headers)
    if operation == "revoke-invite":
        return await client.delete(invite_path(account_id, invite_id), headers=headers)
    if operation == "list-members":
        return await client.get(members_path(account_id), headers=headers)
    if operation == "remove-member":
        return await client.delete(member_path(account_id, user_id), headers=headers)
    return await join(client, token_value, headers or {})


# Каждая операция без заголовка; присоединение и удаление участника — ещё и с
# непригодным токеном (просрочен; изменена подпись).
REJECTED = [(operation, "no-header") for operation in SHARING_OPERATIONS] + [
    ("join", "expired"),
    ("remove-member", "altered-signature"),
]


@pytest.mark.parametrize(("operation", "case"), REJECTED)
async def test_operation_without_valid_token_gets_401_like_me(
    app: FastAPI, client: httpx.AsyncClient, operation: str, case: str
) -> None:
    """Сценарии «Заголовок Authorization отсутствует», «Недействительный или просроченный
    токен» и «Отклонённый запрос ничего не меняет»: 401 с `WWW-Authenticate: Bearer`,
    тело побайтно равно телу ответа `GET /api/me` на запрос с тем же заголовком; списки
    приглашений и участников не изменились."""
    people = await sharing(app)
    invite_id, token_value = await make_invite(
        app, account_id=people.account_id, created_by=people.owner_id
    )
    before = await state_of(client, people)
    headers = rejected_requests(token_for(people.owner_id), people.owner_id)[case]

    response = await request_operation(
        client,
        operation,
        headers=headers,
        account_id=people.account_id,
        invite_id=invite_id,
        user_id=people.member_id,
        token_value=token_value,
    )
    reference = await client.get(ME_PATH, headers=headers)

    assert response.status_code == 401, (operation, case, response.text)
    assert response.headers["www-authenticate"] == "Bearer"
    assert response.content == reference.content
    assert response.headers["content-type"] == reference.headers["content-type"]
    assert await state_of(client, people) == before


async def state_of(client: httpx.AsyncClient, cast: Cast) -> tuple[list[str], list[str]]:
    """Списки активных приглашений и участников счёта — сравниваются до и после
    отвергнутых запросов."""
    return (
        await listed_invite_ids(client, cast.owner, cast.account_id),
        await member_user_ids(client, cast.owner, cast.account_id),
    )


NOT_A_UUID = "not-a-uuid"


async def test_request_data_then_account_then_ownership_are_checked_in_order(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Токен проверяется раньше данных запроса», «Данные запроса проверяются
    раньше поиска счёта», «Идентификаторы в пути — UUID», «Недоступный счёт раньше
    вложенного ресурса» и «Право владельца раньше поиска вложенного ресурса»."""
    people = await sharing(app)
    invite_id, _ = await make_invite(app, account_id=people.account_id, created_by=people.owner_id)
    missing = uuid.uuid4()

    # 1. Токен — раньше данных запроса: без токена не-UUID в пути даёт 401, а не 422.
    anonymous = await client.delete(invite_path(missing, NOT_A_UUID))
    assert (anonymous.status_code, anonymous.json()) == (401, UNAUTHORIZED_BODY)

    # 2. Данные запроса — раньше поиска счёта: несуществующий счёт и не-UUID вложенного
    #    идентификатора дают 422 с расположением ошибки, а не 404.
    nested = [
        await client.delete(invite_path(missing, NOT_A_UUID), headers=people.owner),
        await client.delete(member_path(missing, NOT_A_UUID), headers=people.owner),
    ]
    for response, parameter in zip(nested, ("invite_id", "user_id"), strict=True):
        assert response.status_code == 422, response.text
        (error,) = response.json()["detail"]
        assert (error["type"], error["loc"]) == ("uuid_parsing", ["path", parameter])

    # 3. `account_id` не UUID — одинаково для двух пользователей.
    malformed = [
        await client.get(invites_path(NOT_A_UUID), headers=headers)
        for headers in (people.owner, people.outsider)
    ]
    for response in malformed:
        assert response.status_code == 422, response.text
        assert response.json()["detail"][0]["loc"] == ["path", "account_id"]
    assert (malformed[0].content, malformed[0].headers) == (
        malformed[1].content,
        malformed[1].headers,
    )

    # 4 и 5. Счёт — раньше вложенного ресурса, право владельца — раньше поиска вложенного:
    #    постороннему 404, участнику 403 при любом идентификаторе — существующем или нет.
    for nested_id in (invite_id, uuid.uuid4()):
        for headers, expected in ((people.outsider, 404), (people.member, 403)):
            response = await client.delete(
                invite_path(people.account_id, nested_id), headers=headers
            )
            assert (response.status_code, response.json()) == (
                expected,
                NOT_FOUND_BODY if expected == 404 else FORBIDDEN_BODY,
            )
    for nested_user in (people.member_id, uuid.uuid4()):
        for headers, expected in ((people.outsider, 404), (people.member, 403)):
            response = await client.delete(
                member_path(people.account_id, nested_user), headers=headers
            )
            assert (response.status_code, response.json()) == (
                expected,
                NOT_FOUND_BODY if expected == 404 else FORBIDDEN_BODY,
            )
    assert await member_user_ids(client, people.owner, people.account_id) == [
        str(people.owner_id),
        str(people.member_id),
    ]
    assert str(invite_id) in await listed_invite_ids(client, people.owner, people.account_id)

    # 404 для несуществующего и недоступного счёта неотличим на всех пяти маршрутах
    # с `{account_id}`.
    routes = [
        lambda account_id, headers: client.post(invites_path(account_id), headers=headers),
        lambda account_id, headers: client.get(invites_path(account_id), headers=headers),
        lambda account_id, headers: client.delete(
            invite_path(account_id, invite_id), headers=headers
        ),
        lambda account_id, headers: client.get(members_path(account_id), headers=headers),
        lambda account_id, headers: client.delete(
            member_path(account_id, people.member_id), headers=headers
        ),
    ]
    for request in routes:
        responses = [
            await request(missing, people.owner),
            await request(people.account_id, people.outsider),
        ]
        for response in responses:
            assert (response.status_code, response.json()) == (404, NOT_FOUND_BODY)
        assert (responses[0].content, responses[0].headers["content-type"]) == (
            responses[1].content,
            responses[1].headers["content-type"],
        )


NOT_JSON = b'{"token": "abc'
JSON_CONTENT_TYPE = {"Content-Type": "application/json"}


async def test_invalid_json_is_rejected_regardless_of_token_but_parsed_after_it(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Некорректный JSON отклоняется независимо от токена» и «Тело без заголовка
    Content-Type»: с заголовком `application/json` некорректное тело даёт 422 и без токена,
    и с токеном; без заголовка тело как JSON не разбирается — без токена 401, с токеном 422."""
    people = await sharing(app)

    with_content_type = [
        await client.post(JOIN_PATH, content=NOT_JSON, headers={**JSON_CONTENT_TYPE, **headers})
        for headers in ({}, people.outsider)
    ]
    without_content_type = [
        await client.post(JOIN_PATH, content=NOT_JSON, headers=headers)
        for headers in (None, people.outsider)
    ]

    for response in with_content_type:
        assert response.status_code == 422, response.text
        assert "json_invalid" in [error["type"] for error in response.json()["detail"]]
    assert [response.status_code for response in without_content_type] == [401, 422]
    assert await member_user_ids(client, people.owner, people.account_id) == [
        str(people.owner_id),
        str(people.member_id),
    ]


# --- Неразглашение токена ---


async def test_token_never_appears_in_logs_or_error_bodies(
    app: FastAPI, client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Серия запросов с токеном»: после создания приглашения, успешного
    присоединения, присоединения с неизвестным токеном, присоединения владельца (409),
    отзыва приглашения и удаления участника ни в одной записи журнала (уровень DEBUG) и
    ни в одном теле ответа 404 и 409 нет ни токена приглашения, ни его хеша, ни токенов
    доступа пользователей."""
    people = await sharing(app)
    invite_id, token_value = await make_invite(
        app, account_id=people.account_id, created_by=people.owner_id
    )
    unknown_token = generate_invite_token()
    access_tokens = [
        headers["Authorization"].removeprefix("Bearer ")
        for headers in (people.owner, people.member, people.outsider)
    ]

    with caplog.at_level(logging.DEBUG, logger="app"):
        created = await client.post(invites_path(people.account_id), headers=people.owner)
        joined = await join(client, token_value, people.outsider)
        unknown = await join(client, unknown_token, people.outsider)
        own_account = await join(client, token_value, people.owner)
        revoked = await client.delete(
            invite_path(people.account_id, invite_id), headers=people.owner
        )
        removed = await client.delete(
            member_path(people.account_id, people.outsider_id), headers=people.owner
        )

    assert [response.status_code for response in (created, joined, unknown, own_account)] == [
        201,
        200,
        404,
        409,
    ]
    assert (revoked.status_code, removed.status_code) == (204, 204)
    created_token = created.json()["token"]
    log = rendered_log(caplog)
    for secret in (token_value, created_token, unknown_token, *access_tokens):
        for value in (secret, hash_invite_token(secret)):
            assert value not in log, "в журнале"
            assert value not in unknown.text, "в теле 404"
            assert value not in own_account.text, "в теле 409"


# --- Удаление счёта удаляет приглашения и доступы ---


async def stored_row_count(
    app: FastAPI, model: type[AccountShare] | type[AccountInvite], account_id: uuid.UUID
) -> int:
    """Число строк таблицы (`model`), связанных со счётом, — в новом сеансе."""
    async with app_session(app) as session:
        return (
            await session.execute(
                select(func.count()).select_from(model).where(model.account_id == account_id)
            )
        ).scalar_one()


async def test_deleting_account_cascades_to_invites_and_shares(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Счёт удалён»: после `DELETE /api/accounts/{account_id}` счёт исчезает из
    списков его участников, список участников счёта отвечает 404, в базе не осталось ни
    приглашений, ни записей доступа с этим счётом, а присоединение по его токену даёт 404;
    приглашения и доступы другого счёта на месте."""
    owner_id = await make_user(app)
    removed_id = await make_account(app, owner_id=owner_id, name="Удаляемый")
    kept_id = await make_account(app, owner_id=owner_id, name="Оставляемый")
    first_member, second_member, kept_member = (
        await make_user(app),
        await make_user(app),
        await make_user(app),
    )
    for member_id in (first_member, second_member):
        await make_member(app, account_id=removed_id, user_id=member_id)
    await make_member(app, account_id=kept_id, user_id=kept_member)
    _, removed_token = await make_invite(app, account_id=removed_id, created_by=owner_id)
    await make_invite(app, account_id=removed_id, created_by=owner_id)
    kept_invite, _ = await make_invite(app, account_id=kept_id, created_by=owner_id)
    assert await stored_row_count(app, AccountShare, removed_id) == 2

    response = await client.delete(
        account_path(removed_id), headers=bearer_headers(token_for(owner_id))
    )

    assert response.status_code == 204, response.text
    for member_id in (first_member, second_member):
        headers = bearer_headers(token_for(member_id))
        assert str(removed_id) not in await listed_account_ids(client, headers)
        assert (await client.get(members_path(removed_id), headers=headers)).status_code == 404
    assert (
        await join(client, removed_token, bearer_headers(token_for(first_member)))
    ).status_code == 404
    assert await stored_row_count(app, AccountInvite, removed_id) == 0
    assert await stored_row_count(app, AccountShare, removed_id) == 0
    assert await stored_row_count(app, AccountInvite, kept_id) == 1
    assert await stored_row_count(app, AccountShare, kept_id) == 1
    owner = bearer_headers(token_for(owner_id))
    assert await member_user_ids(client, owner, kept_id) == [str(owner_id), str(kept_member)]
    assert await listed_invite_ids(client, owner, kept_id) == [str(kept_invite)]
