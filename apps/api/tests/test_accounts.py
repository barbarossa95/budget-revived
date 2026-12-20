"""Тесты маршрутов счетов `/api/accounts` — сценарии требований способности `accounts`:
список, создание, переименование, удаление, имя, токен, порядок проверок и метки времени."""

import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, true, update

from app.core.request_limits import MAX_REQUEST_BODY_BYTES, REQUEST_TOO_LARGE_DETAIL
from app.models import account as account_model
from app.models.account import Account
from tests.accounts import ACCOUNTS_PATH, NOT_FOUND_BODY, account_path, make_account
from tests.helpers import UTC_OFFSET, app_session
from tests.sharing import FORBIDDEN_BODY, make_member
from tests.telegram import (
    REJECTED_REQUESTS,
    bearer_headers,
    claims_of,
    make_user,
    rejected_requests,
    token_for,
)

# Элемент списка и тело ответа создания и переименования — ровно эти поля.
RESPONSE_FIELDS = {"id", "name", "role", "created_at"}
ME_PATH = "/api/me"
NEW_NAME = "Новое имя"


async def headers_of(app: FastAPI, user_id: uuid.UUID | None = None) -> dict[str, str]:
    """Заголовки действительного запроса от нового (или заданного) пользователя."""
    owner_id = user_id if user_id is not None else await make_user(app)
    return bearer_headers(token_for(owner_id))


async def rename(
    client: httpx.AsyncClient,
    account_id: uuid.UUID | str,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """`PATCH` счёта с корректным телом; `headers=None` — запрос без токена."""
    return await client.patch(account_path(account_id), json={"name": NEW_NAME}, headers=headers)


async def remove(
    client: httpx.AsyncClient,
    account_id: uuid.UUID | str,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """`DELETE` счёта."""
    return await client.delete(account_path(account_id), headers=headers)


# Запрос к счёту по идентификатору: `PATCH` с телом или `DELETE`.
AccountRequest = Callable[..., Awaitable[httpx.Response]]
ACCOUNT_REQUESTS: list[tuple[str, AccountRequest]] = [("patch", rename), ("delete", remove)]


def ids_of(body: list[dict[str, object]]) -> list[uuid.UUID]:
    return [uuid.UUID(str(item["id"])) for item in body]


async def stored_owner_id(app: FastAPI, account_id: uuid.UUID) -> uuid.UUID:
    """Владелец счёта из базы — скалярным `SELECT` в новом сеансе."""
    async with app_session(app) as session:
        statement = select(Account.owner_id).where(Account.id == account_id)
        owner_id: uuid.UUID = (await session.execute(statement)).scalar_one()
    return owner_id


async def stored_name(app: FastAPI, account_id: uuid.UUID) -> str | None:
    """Имя счёта из базы или `None`, если счёта нет (скалярный `SELECT` в новом сеансе)."""
    async with app_session(app) as session:
        statement = select(Account.name).where(Account.id == account_id)
        name: str | None = (await session.execute(statement)).scalar_one_or_none()
    return name


async def account_count(app: FastAPI, owner_id: uuid.UUID) -> int:
    """Число счетов пользователя в базе (база у тестов общая — счёт по владельцу)."""
    async with app_session(app) as session:
        statement = select(func.count()).select_from(Account).where(Account.owner_id == owner_id)
        count: int = (await session.execute(statement)).scalar_one()
    return count


def created_at_of(body: dict[str, object]) -> datetime:
    """`created_at` тела ответа, разобранный как дата ISO 8601."""
    return datetime.fromisoformat(str(body["created_at"]))


def validation_errors(response: httpx.Response) -> list[dict[str, Any]]:
    """`detail` ответа 422 — стандартный список ошибок валидации."""
    detail = response.json()["detail"]
    assert isinstance(detail, list)
    return detail


# --- Список счетов ---


async def test_user_without_accounts_gets_empty_list(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Нет счетов»: 200 с пустым массивом."""
    headers = await headers_of(app)

    response = await client.get(ACCOUNTS_PATH, headers=headers)

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json() == []


async def test_list_returns_own_accounts_with_exact_fields_and_role_owner(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Собственные счета» и «Роль всегда owner»: массив из двух элементов, каждый
    ровно с полями `id`, `name`, `role`, `created_at`; `id` — строки UUID; роль — `owner`."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    cash_id = await make_account(app, owner_id=user_id, name="Наличные")
    card_id = await make_account(app, owner_id=user_id, name="Карта")

    response = await client.get(ACCOUNTS_PATH, headers=headers)

    assert response.status_code == 200
    body = response.json()
    assert isinstance(body, list)
    assert len(body) == 2
    assert {item["name"] for item in body} == {"Наличные", "Карта"}
    assert set(ids_of(body)) == {cash_id, card_id}
    for item in body:
        assert set(item) == RESPONSE_FIELDS
        assert item["role"] == "owner"
        assert isinstance(item["id"], str)
        assert item["id"] == str(uuid.UUID(item["id"]))
        assert created_at_of(item).utcoffset() == UTC_OFFSET


async def test_list_does_not_include_other_users_accounts(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Чужие счета не попадают в список»: у второго пользователя свои счета."""
    user_id = await make_user(app)
    other_id = await make_user(app)
    await make_account(app, owner_id=other_id, name="Чужой 1")
    await make_account(app, owner_id=other_id, name="Чужой 2")
    own_id = await make_account(app, owner_id=user_id, name="Свой")

    response = await client.get(ACCOUNTS_PATH, headers=bearer_headers(token_for(user_id)))

    assert response.status_code == 200
    assert ids_of(response.json()) == [own_id]


# --- Создание счёта ---


async def test_create_returns_201_and_account_appears_in_list(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Первый счёт»: 201 ровно с полями счёта; в списке — элемент с тем же `id`;
    владелец в базе — пользователь из токена."""
    user_id = await make_user(app)
    token = token_for(user_id)
    headers = bearer_headers(token)
    before = datetime.now(UTC)

    response = await client.post(ACCOUNTS_PATH, json={"name": "Наличные"}, headers=headers)

    after = datetime.now(UTC)
    assert response.status_code == 201
    # Тело ответа содержит весь счёт — заголовок `Location` не нужен.
    assert "location" not in response.headers
    account = response.json()
    assert set(account) == RESPONSE_FIELDS
    assert account["name"] == "Наличные"
    assert account["role"] == "owner"
    account_id = uuid.UUID(account["id"])
    assert created_at_of(account).utcoffset() == UTC_OFFSET
    assert before <= created_at_of(account) <= after

    assert await stored_owner_id(app, account_id) == user_id
    assert uuid.UUID(str(claims_of(token)["sub"])) == user_id

    listing = await client.get(ACCOUNTS_PATH, headers=headers)
    assert listing.status_code == 200
    assert ids_of(listing.json()) == [account_id]
    assert listing.json()[0] == account


async def test_create_strips_surrounding_whitespace_of_name(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Краевые пробелы отбрасываются»: «  Карта  » сохраняется как «Карта»."""
    headers = await headers_of(app)

    response = await client.post(ACCOUNTS_PATH, json={"name": "  Карта  "}, headers=headers)

    assert response.status_code == 201
    assert response.json()["name"] == "Карта"
    listing = await client.get(ACCOUNTS_PATH, headers=headers)
    assert [item["name"] for item in listing.json()] == ["Карта"]


async def test_same_name_is_allowed_for_different_accounts(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Одинаковые имена допустимы»: два счёта «Наличные» — с разными `id`,
    оба в списке."""
    headers = await headers_of(app)

    first = await client.post(ACCOUNTS_PATH, json={"name": "Наличные"}, headers=headers)
    second = await client.post(ACCOUNTS_PATH, json={"name": "Наличные"}, headers=headers)

    assert (first.status_code, second.status_code) == (201, 201)
    assert first.json()["id"] != second.json()["id"]
    listing = await client.get(ACCOUNTS_PATH, headers=headers)
    assert set(ids_of(listing.json())) == {
        uuid.UUID(first.json()["id"]),
        uuid.UUID(second.json()["id"]),
    }
    assert [item["name"] for item in listing.json()] == ["Наличные", "Наличные"]


async def test_created_at_in_responses_is_utc_timestamp_of_creation(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Метки в теле ответа — ISO 8601 с указанием UTC (`…Z`), а не наивная дата; метка
    элемента списка совпадает с меткой ответа создания."""
    headers = await headers_of(app)

    created = await client.post(ACCOUNTS_PATH, json={"name": "Наличные"}, headers=headers)
    listed = await client.get(ACCOUNTS_PATH, headers=headers)

    assert str(created.json()["created_at"]).endswith("Z")
    assert created_at_of(created.json()) == created_at_of(listed.json()[0])


# --- Переименование счёта ---


async def test_rename_of_own_account_keeps_id_role_and_created_at(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Переименование»: 200, тот же `id`, новое имя, роль `owner`, `created_at`
    как в ответе создания; элемент списка показывает новое имя, в базе — новое имя."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    created = (await client.post(ACCOUNTS_PATH, json={"name": "Наличные"}, headers=headers)).json()
    account_id = uuid.UUID(created["id"])

    response = await client.patch(account_path(account_id), json={"name": "Карта"}, headers=headers)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == RESPONSE_FIELDS
    assert body == {**created, "name": "Карта"}
    assert await stored_name(app, account_id) == "Карта"
    listing = await client.get(ACCOUNTS_PATH, headers=headers)
    assert [(item["id"], item["name"]) for item in listing.json()] == [(str(account_id), "Карта")]


async def test_rename_strips_surrounding_whitespace_of_name(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Правило имени действует и при переименовании: «  Карта  » сохраняется как «Карта»."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")

    response = await client.patch(
        account_path(account_id), json={"name": "  Карта  "}, headers=headers
    )

    assert response.status_code == 200
    assert response.json()["name"] == "Карта"
    assert await stored_name(app, account_id) == "Карта"


async def test_rename_to_the_same_name_returns_the_same_account(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Переименование в то же имя»: 200 с теми же `id`, `name` и `created_at`."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    moment = datetime.now(UTC) - timedelta(minutes=5)
    account_id = await make_account(app, owner_id=user_id, name="Наличные", created_at=moment)

    response = await client.patch(
        account_path(account_id), json={"name": "Наличные"}, headers=headers
    )

    assert response.status_code == 200
    body = response.json()
    assert set(body) == RESPONSE_FIELDS
    assert body["id"] == str(account_id)
    assert body["name"] == "Наличные"
    assert body["role"] == "owner"
    assert created_at_of(body) == moment


async def test_rename_keeps_created_at_however_much_time_has_passed(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Метка создания не меняется», когда между созданием и переименованием
    прошло время: счёт создан час назад — переименование возвращает ту же метку."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    an_hour_ago = datetime.now(UTC) - timedelta(hours=1)
    account_id = await make_account(app, owner_id=user_id, name="Наличные", created_at=an_hour_ago)

    response = await rename(client, account_id, headers)

    assert response.status_code == 200
    assert created_at_of(response.json()) == an_hour_ago
    assert response.json()["name"] == NEW_NAME


async def test_uppercase_uuid_addresses_the_same_account(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Идентификатор принимается в любой форме, которую разбирает pydantic: верхний регистр
    адресует тот же счёт, ответ возвращает канонический (`id` в нижнем регистре)."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")

    response = await rename(client, str(account_id).upper(), headers)

    assert response.status_code == 200
    assert response.json()["id"] == str(account_id)


# --- Удаление счёта ---


async def test_delete_returns_204_without_body_and_removes_account(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Удаление»: 204 с пустым телом (без `Content-Type`); счёт исчезает из
    списка и из базы, остальные счета остаются."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    removed_id = await make_account(app, owner_id=user_id, name="Наличные")
    kept_id = await make_account(app, owner_id=user_id, name="Карта")

    response = await remove(client, removed_id, headers)

    assert response.status_code == 204
    assert response.content == b""
    assert "content-type" not in response.headers
    assert await stored_name(app, removed_id) is None
    listing = await client.get(ACCOUNTS_PATH, headers=headers)
    assert ids_of(listing.json()) == [kept_id]


async def test_repeated_delete_gets_404(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Сценарий «Повторное удаление»: тот же идентификатор второй раз — 404 «Not Found»."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    assert (await remove(client, account_id, headers)).status_code == 204

    response = await remove(client, account_id, headers)

    assert response.status_code == 404
    assert response.json() == NOT_FOUND_BODY
    assert "www-authenticate" not in response.headers


# --- Недоступный или несуществующий счёт ---


async def test_patch_and_delete_of_missing_or_foreign_account_get_identical_404(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Счёт не существует», «Счёт без доступа», «Ответы неотличимы»: `PATCH` и
    `DELETE` для несуществующего и для чужого счёта — 404 «Not Found», совпадающие по
    статусу, телу и `Content-Type`; чужой счёт не изменился и остался в списке владельца."""
    user_id = await make_user(app)
    other_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    foreign_id = await make_account(app, owner_id=other_id, name="Чужой")
    missing_id = uuid.uuid4()

    for method, request in ACCOUNT_REQUESTS:
        responses = []
        for account_id in (missing_id, foreign_id):
            response = await request(client, account_id, headers)
            assert response.status_code == 404, method
            assert response.json() == NOT_FOUND_BODY, method
            responses.append(response)
        assert responses[0].content == responses[1].content, method
        assert responses[0].headers["content-type"] == responses[1].headers["content-type"]
        assert responses[0].headers["content-type"] == "application/json"

    assert await stored_name(app, foreign_id) == "Чужой"
    listing = await client.get(ACCOUNTS_PATH, headers=bearer_headers(token_for(other_id)))
    assert [(item["id"], item["name"]) for item in listing.json()] == [(str(foreign_id), "Чужой")]


async def test_non_uuid_account_id_is_rejected_identically_for_any_user(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Идентификатор не UUID»: 422 со стандартным списком ошибок, тип
    `uuid_parsing`, расположение `["path", "account_id"]`; ответ одинаков для двух
    пользователей и не зависит от того, какие счета существуют."""
    first_id = await make_user(app)
    second_id = await make_user(app)
    # У первого пользователя есть счёт, у второго нет.
    await make_account(app, owner_id=first_id, name="Счёт")

    for method, request in ACCOUNT_REQUESTS:
        responses = []
        for user_id in (first_id, second_id):
            response = await request(client, "not-a-uuid", bearer_headers(token_for(user_id)))
            assert response.status_code == 422, method
            (error,) = validation_errors(response)
            assert error["type"] == "uuid_parsing", method
            assert error["loc"] == ["path", "account_id"], method
            responses.append(response)
        assert responses[0].headers == responses[1].headers, method
        assert responses[0].content == responses[1].content, method


async def test_invalid_body_is_rejected_before_account_lookup(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Тело проверяется раньше поиска счёта»: с действительным токеном `PATCH`
    с неверным телом для несуществующего счёта — 422, а не 404."""
    headers = await headers_of(app)

    response = await client.patch(account_path(uuid.uuid4()), json={"name": "   "}, headers=headers)

    assert response.status_code == 422
    assert isinstance(validation_errors(response), list)


@pytest.mark.parametrize("has_token", [False, True], ids=["without-token", "with-token"])
@pytest.mark.parametrize("method", ["post", "patch"])
async def test_body_over_64_kib_gets_413_on_create_and_rename(
    app: FastAPI, client: httpx.AsyncClient, method: str, has_token: bool
) -> None:
    """Тело больше 64 КиБ — 413 в проектной форме (общий лимит тела), и на `POST`, и на
    `PATCH`. Лимит срабатывает раньше проверки токена (порядок проверок: 413 → 401),
    поэтому без токена ответ тот же — не 401."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id)) if has_token else None
    target = ACCOUNTS_PATH if method == "post" else account_path(uuid.uuid4())
    oversized = {"name": "а" * MAX_REQUEST_BODY_BYTES}

    response = await getattr(client, method)(target, json=oversized, headers=headers)

    assert response.status_code == 413, (method, has_token, response.text)
    assert response.json() == {"detail": REQUEST_TOO_LARGE_DETAIL}
    assert "www-authenticate" not in response.headers
    assert await account_count(app, user_id) == 0


# --- Управление счётом зависит от владения, а не от видимости ---


@pytest.mark.parametrize(("method", "send"), ACCOUNT_REQUESTS)
async def test_widened_visibility_does_not_open_management_to_foreign_accounts(
    app: FastAPI,
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    send: AccountRequest,
) -> None:
    """Управлять счётом может только владелец; тот, кому счёт лишь виден, — не может.
    Видимость здесь искусственно расширена до «всё видно» (`visible_to` → `true()`), чтобы
    проверка не зависела от настоящего состава участников: чужой счёт попадает в список
    с ролью `member`, но его переименование и удаление отвечают участнику 403, и счёт
    остаётся прежним."""
    monkeypatch.setattr(account_model, "visible_to", lambda user_id: true())
    user_id = await make_user(app)
    other_id = await make_user(app)
    await make_account(app, owner_id=user_id, name="Свой")
    foreign_id = await make_account(app, owner_id=other_id, name="Чужой")
    headers = bearer_headers(token_for(user_id))

    listing = await client.get(ACCOUNTS_PATH, headers=headers)
    response = await send(client, foreign_id, headers)

    # Видимость действительно расширена: чужой счёт виден — как счёт участника.
    roles = {item["id"]: item["role"] for item in listing.json()}
    assert roles[str(foreign_id)] == "member"
    assert response.status_code == 403, method
    assert response.json() == FORBIDDEN_BODY, method
    assert "www-authenticate" not in response.headers
    assert await stored_name(app, foreign_id) == "Чужой"
    assert await stored_owner_id(app, foreign_id) == other_id


# --- Общие счета в списке; управление общим счётом ---


async def test_list_includes_shared_account_once_with_role_member_in_creation_order(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарии «Общий счёт», «Роль по праву доступа» и «Общий счёт в общем порядке»:
    общий счёт входит в список ровно один раз с `role` `member`, именем и временем
    создания счёта; у пользователя с одним своим счётом и одним общим роли `owner` и
    `member`; общий счёт, созданный раньше своего, предшествует ему независимо от
    времени присоединения."""
    user_id = await make_user(app)
    other_id = await make_user(app)
    base = datetime.now(UTC) - timedelta(hours=1)
    shared_id = await make_account(app, owner_id=other_id, name="Семейный", created_at=base)
    own_id = await make_account(
        app, owner_id=user_id, name="Мой", created_at=base + timedelta(minutes=30)
    )
    # Присоединился к общему счёту позже создания своего — порядок задаёт время счёта.
    await make_member(
        app, account_id=shared_id, user_id=user_id, created_at=base + timedelta(minutes=45)
    )

    response = await client.get(ACCOUNTS_PATH, headers=bearer_headers(token_for(user_id)))

    assert response.status_code == 200
    body = response.json()
    assert [(item["name"], item["role"]) for item in body] == [
        ("Семейный", "member"),
        ("Мой", "owner"),
    ]
    shared = body[0]
    assert set(shared) == RESPONSE_FIELDS
    assert shared["id"] == str(shared_id)
    assert created_at_of(shared) == base
    assert body[1]["id"] == str(own_id)


async def test_member_cannot_rename_or_delete_shared_account(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Счёт участника» и «Право управления проверяется после данных запроса и
    поиска счёта»: `PATCH` и `DELETE` участника дают 403 `{"detail": "Forbidden"}` —
    но с неверным телом сначала 422; счёт сохраняет имя и остаётся в списках владельца
    и участника."""
    owner_id = await make_user(app)
    member_id = await make_user(app)
    account_id = await make_account(app, owner_id=owner_id, name="Семейный")
    await make_member(app, account_id=account_id, user_id=member_id)
    member = bearer_headers(token_for(member_id))
    owner = bearer_headers(token_for(owner_id))

    invalid_body = await client.patch(
        account_path(account_id), json={"name": "   "}, headers=member
    )
    responses = [await rename(client, account_id, member), await remove(client, account_id, member)]

    assert invalid_body.status_code == 422
    for response in responses:
        assert response.status_code == 403, response.text
        assert response.json() == FORBIDDEN_BODY
        assert "www-authenticate" not in response.headers
    assert await stored_name(app, account_id) == "Семейный"
    for headers in (owner, member):
        listing = await client.get(ACCOUNTS_PATH, headers=headers)
        assert [(item["id"], item["name"]) for item in listing.json()] == [
            (str(account_id), "Семейный")
        ]


# --- Счета доступны только с действительным токеном; порядок проверок ---

# Четыре операции счетов по имени: `get`, `create` и операции с идентификатором счёта.
OPERATIONS = ["get", "create", "rename", "delete"]


async def request_operation(
    client: httpx.AsyncClient,
    operation: str,
    *,
    headers: dict[str, str] | None,
    account_id: uuid.UUID | str,
) -> httpx.Response:
    """Запрос операции счетов: тело у операций с телом — корректное, идентификатор —
    заданный (`headers=None` — запрос без заголовка `Authorization`)."""
    if operation == "get":
        return await client.get(ACCOUNTS_PATH, headers=headers)
    if operation == "create":
        return await client.post(ACCOUNTS_PATH, json={"name": "Наличные"}, headers=headers)
    if operation == "rename":
        return await rename(client, account_id, headers)
    return await remove(client, account_id, headers)


@pytest.mark.parametrize("case", REJECTED_REQUESTS)
@pytest.mark.parametrize("operation", OPERATIONS)
async def test_operation_without_valid_token_gets_401_like_me(
    app: FastAPI, client: httpx.AsyncClient, operation: str, case: str
) -> None:
    """Сценарии «Заголовок Authorization отсутствует» и «Недействительный или просроченный
    токен»: 401 с `WWW-Authenticate: Bearer`, тело побайтно равно телу ответа `GET /api/me`
    на запрос с тем же заголовком. Операции с телом взяты с корректным телом, с
    идентификатором — для существующего счёта."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = rejected_requests(token_for(user_id), user_id)[case]

    response = await request_operation(client, operation, headers=headers, account_id=account_id)
    reference = await client.get(ME_PATH, headers=headers)

    assert response.status_code == 401, (operation, case)
    assert response.headers["www-authenticate"] == "Bearer", (operation, case)
    assert response.content == reference.content, (operation, case)
    assert response.headers["content-type"] == reference.headers["content-type"]


async def test_rejected_requests_leave_the_database_unchanged(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Отклонённый запрос ничего не меняет»: после всех отвергнутых запросов
    ко всем четырём операциям счёт носит прежнее имя, список прежний, новый счёт не создан."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = bearer_headers(token_for(user_id))
    listing_before = (await client.get(ACCOUNTS_PATH, headers=headers)).json()
    assert len(listing_before) == 1

    statuses = []
    for operation in OPERATIONS:
        for case, rejected in rejected_requests(token_for(user_id), user_id).items():
            response = await request_operation(
                client, operation, headers=rejected, account_id=account_id
            )
            statuses.append((operation, case, response.status_code))

    assert statuses == [
        (operation, case, 401) for operation in OPERATIONS for case in REJECTED_REQUESTS
    ]
    assert await stored_name(app, account_id) == "Наличные"
    assert await account_count(app, user_id) == 1
    listing_after = (await client.get(ACCOUNTS_PATH, headers=headers)).json()
    assert listing_after == listing_before


@pytest.mark.parametrize("operation", ["create", "rename", "delete"])
async def test_token_is_checked_before_path_and_body(
    app: FastAPI, client: httpx.AsyncClient, operation: str
) -> None:
    """Сценарий «Токен проверяется раньше данных запроса»: без токена не-UUID в пути
    и тело, не проходящее схему, получают 401, а не 422."""
    if operation == "create":
        response = await client.post(ACCOUNTS_PATH, json={"name": "   "})
    elif operation == "rename":
        response = await client.patch(
            account_path("not-a-uuid"), json={"name": "   "}, headers=None
        )
    else:
        response = await client.delete(account_path("not-a-uuid"))

    assert response.status_code == 401, operation
    assert response.json() == {"detail": "Недействительный или просроченный токен"}


# Тело, не являющееся корректным JSON (незакрытая строка), — отправляется байтами:
# httpx для `content=` заголовок `Content-Type` не добавляет.
NOT_JSON = '{"name": "Наличные'.encode()
JSON_CONTENT_TYPE = {"Content-Type": "application/json"}


@pytest.mark.parametrize("has_token", [False, True])
async def test_invalid_json_with_json_content_type_is_rejected_regardless_of_token(
    app: FastAPI, client: httpx.AsyncClient, has_token: bool
) -> None:
    """Сценарий «Некорректный JSON отклоняется независимо от токена»: тело с заголовком
    `Content-Type: application/json`, не являющееся корректным JSON, — 422 с ошибкой
    `json_invalid` и без токена, и с токеном; на `POST` и на `PATCH`."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = {**JSON_CONTENT_TYPE, **(bearer_headers(token_for(user_id)) if has_token else {})}

    created = await client.post(ACCOUNTS_PATH, content=NOT_JSON, headers=headers)
    renamed = await client.patch(account_path(account_id), content=NOT_JSON, headers=headers)

    for response in (created, renamed):
        assert response.status_code == 422, (has_token, response.text)
        types = [error["type"] for error in validation_errors(response)]
        assert "json_invalid" in types, types
    assert await account_count(app, user_id) == 1
    assert await stored_name(app, account_id) == "Наличные"


@pytest.mark.parametrize("has_token", [False, True])
async def test_invalid_json_without_content_type_is_checked_after_token(
    app: FastAPI, client: httpx.AsyncClient, has_token: bool
) -> None:
    """Сценарий «Тело без заголовка Content-Type»: без заголовка тело как JSON не
    разбирается — без токена ответ 401, с действительным токеном — 422."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = bearer_headers(token_for(user_id)) if has_token else None

    created = await client.post(ACCOUNTS_PATH, content=NOT_JSON, headers=headers)
    renamed = await client.patch(account_path(account_id), content=NOT_JSON, headers=headers)

    for response in (created, renamed):
        assert response.status_code == (422 if has_token else 401), (has_token, response.text)
        if has_token:
            # Тело как JSON не разбиралось: ошибка — не о синтаксисе JSON.
            assert "json_invalid" not in [error["type"] for error in validation_errors(response)]
        else:
            assert response.headers["www-authenticate"] == "Bearer"
    assert await account_count(app, user_id) == 1
    assert await stored_name(app, account_id) == "Наличные"


# --- Имя счёта проверяется ---

# Операции с телом: `post` создаёт счёт, `patch` переименовывает существующий.
NAME_METHODS = ["post", "patch"]


async def send_name(
    client: httpx.AsyncClient,
    method: str,
    account_id: uuid.UUID,
    *,
    headers: dict[str, str] | None,
    json_body: object = None,
    content: bytes | None = None,
) -> httpx.Response:
    """Запрос с телом к созданию (`post`) или к переименованию (`patch`) счёта."""
    path = ACCOUNTS_PATH if method == "post" else account_path(account_id)
    return await getattr(client, method)(path, json=json_body, content=content, headers=headers)


# Тело → типы ошибок, которые оно обязано вызвать (остальные ошибки того же ответа не сверяются).
# Символы записаны эскейпами: управляющие и невидимые символы в исходнике не видны.
INVALID_NAME_BODIES = [
    pytest.param({}, {"missing"}, id="missing"),
    pytest.param({"name": None}, {"string_type"}, id="null"),
    pytest.param({"name": 5}, {"string_type"}, id="number"),
    pytest.param({"name": ["a"]}, {"string_type"}, id="list"),
    pytest.param({"name": ""}, {"string_too_short"}, id="empty"),
    pytest.param({"name": "   "}, {"string_too_short"}, id="spaces"),
    pytest.param({"name": "\t\n "}, {"string_too_short"}, id="tabs-and-newlines"),
    pytest.param({"name": "\u00a0\u00a0"}, {"string_too_short"}, id="non-breaking-spaces"),
    pytest.param({"name": "а" * 101}, {"string_too_long"}, id="101-characters"),
    pytest.param({"name": " " + "а" * 101 + " "}, {"string_too_long"}, id="101-with-spaces"),
    # Управляющие символы (категория Unicode `Cc`) — в том числе внутри видимого имени:
    # U+0000, разделители информации U+001C–U+001F, табуляция, NEL U+0085.
    pytest.param({"name": "\x00"}, {"value_error"}, id="null-character"),
    pytest.param({"name": "Кар\x00та"}, {"value_error"}, id="null-character-inside-name"),
    pytest.param({"name": "\x1c\x1d"}, {"value_error"}, id="information-separators"),
    pytest.param({"name": "На\tличные"}, {"value_error"}, id="tab-inside-name"),
    pytest.param({"name": "На\x85личные"}, {"value_error"}, id="nel-inside-name"),
    # Ни одного видимого символа: только невидимые символы формата (Cf) и пробелы.
    pytest.param({"name": "\ufeff"}, {"value_error"}, id="byte-order-mark"),
    pytest.param({"name": "\u202e\u202e"}, {"value_error"}, id="bidi-overrides"),
    pytest.param({"name": "\u200b"}, {"value_error"}, id="zero-width-space"),
    pytest.param({"name": "\u200b \u200b"}, {"value_error"}, id="invisible-around-space"),
]

# Тела байтами — с явным заголовком `Content-Type: application/json` (httpx для `content=`
# его не добавляет): не-JSON и JSON-запись с эскейпом одинокого суррогата — такая строка
# не кодируется в UTF-8 и не сохранилась бы в базе.
INVALID_NAME_RAW_BODIES = [
    pytest.param(NOT_JSON, {"json_invalid"}, id="not-json"),
    pytest.param(b'{"name": "\\ud800"}', {"string_unicode"}, id="lone-surrogate"),
]


@pytest.mark.parametrize("method", NAME_METHODS)
@pytest.mark.parametrize(("body", "expected_types"), INVALID_NAME_BODIES)
async def test_invalid_name_is_rejected_and_changes_nothing(
    app: FastAPI,
    client: httpx.AsyncClient,
    method: str,
    body: dict[str, object],
    expected_types: set[str],
) -> None:
    """Сценарии «Имя отсутствует или не строка», «Имя пусто или состоит из пробелов»,
    «Имя слишком длинное», «Управляющие и невидимые символы»: 422 со стандартным списком
    ошибок; счёт не создан, прежнее имя счёта не изменилось."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = bearer_headers(token_for(user_id))

    response = await send_name(client, method, account_id, headers=headers, json_body=body)

    assert response.status_code == 422, (method, response.text)
    errors = validation_errors(response)
    assert expected_types <= {error["type"] for error in errors}, (method, errors)
    # Отклонение имени — ошибка поля `name` тела, а не другого расположения.
    assert all(error["loc"] == ["body", "name"] for error in errors), (method, errors)
    assert await account_count(app, user_id) == 1
    assert await stored_name(app, account_id) == "Наличные"


@pytest.mark.parametrize("method", NAME_METHODS)
@pytest.mark.parametrize(("body", "expected_types"), INVALID_NAME_RAW_BODIES)
async def test_unparsable_name_body_is_rejected_and_changes_nothing(
    app: FastAPI,
    client: httpx.AsyncClient,
    method: str,
    body: bytes,
    expected_types: set[str],
) -> None:
    """Сценарий «Тело — не JSON» и строка с одиноким суррогатом: 422 со стандартным
    списком ошибок (эхо ввода остаётся кодируемым в UTF-8); счёт не изменился."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = {**JSON_CONTENT_TYPE, **bearer_headers(token_for(user_id))}

    response = await send_name(client, method, account_id, headers=headers, content=body)

    assert response.status_code == 422, (method, response.text)
    types = {error["type"] for error in validation_errors(response)}
    assert expected_types <= types, (method, types)
    assert await account_count(app, user_id) == 1
    assert await stored_name(app, account_id) == "Наличные"


# Отправленное имя → сохранённое (после отбрасывания пробелов по краям).
ACCEPTED_NAMES = [
    pytest.param("а" * 100, "а" * 100, id="100-characters"),
    pytest.param("  " + "б" * 100 + "  ", "б" * 100, id="100-characters-with-spaces"),
    pytest.param("😀" * 100, "😀" * 100, id="100-emoji"),
    pytest.param("Я" * 100, "Я" * 100, id="100-cyrillic-letters"),
]


@pytest.mark.parametrize("method", NAME_METHODS)
@pytest.mark.parametrize(("sent", "stored"), ACCEPTED_NAMES)
async def test_name_of_exactly_100_code_points_is_accepted(
    app: FastAPI, client: httpx.AsyncClient, method: str, sent: str, stored: str
) -> None:
    """Сценарий «Граница длины»: ровно 100 символов (и 100 символов с пробелами по краям)
    приняты — 201 для `POST`, 200 для `PATCH`; предел считает кодовые точки, а не байты:
    100 эмодзи (400 байтов в UTF-8) и 100 кириллических букв допустимы."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = bearer_headers(token_for(user_id))

    response = await send_name(
        client, method, account_id, headers=headers, json_body={"name": sent}
    )

    assert response.status_code == (201 if method == "post" else 200), response.text
    assert response.json()["name"] == stored
    assert await stored_name(app, uuid.UUID(response.json()["id"])) == stored


# Невидимые символы формата внутри видимого имени допустимы: U+200B — по решению
# дизайна (пробелом не считается, имя из одних таких символов отвергается), U+200D и
# U+FE0F — части emoji-последовательностей, без которых emoji распадаются на части.
ACCEPTED_NAMES_WITH_INVISIBLE_CHARACTERS = [
    pytest.param("Кар\u200bта", id="zero-width-space-inside-name"),
    pytest.param("👨\u200d👩\u200d👧 Общий", id="emoji-joined-by-zero-width-joiner"),
    pytest.param("❤\ufe0f Копилка", id="emoji-with-variation-selector"),
]


@pytest.mark.parametrize("method", NAME_METHODS)
@pytest.mark.parametrize("name", ACCEPTED_NAMES_WITH_INVISIBLE_CHARACTERS)
async def test_invisible_characters_inside_a_visible_name_are_accepted(
    app: FastAPI, client: httpx.AsyncClient, method: str, name: str
) -> None:
    """Правило имени отвергает только управляющие символы и имена без единого видимого
    символа; невидимый символ рядом с видимыми — не повод для отказа (201 для `POST`,
    200 для `PATCH`, имя сохраняется как есть)."""
    user_id = await make_user(app)
    account_id = await make_account(app, owner_id=user_id, name="Наличные")
    headers = bearer_headers(token_for(user_id))

    response = await send_name(
        client, method, account_id, headers=headers, json_body={"name": name}
    )

    assert response.status_code == (201 if method == "post" else 200), response.text
    assert response.json()["name"] == name
    assert await stored_name(app, uuid.UUID(response.json()["id"])) == name


# --- Посторонние поля тела ---


@pytest.mark.parametrize("method", NAME_METHODS)
async def test_fields_other_than_name_in_the_body_are_ignored(
    app: FastAPI, client: httpx.AsyncClient, method: str
) -> None:
    """Схема тела принимает только имя, а посторонние поля отбрасывает (`extra="ignore"`
    заявлено явно): чужой `owner_id`, роль `member`, свой `id` и `created_at` в теле не
    меняют ничего — владелец в базе пользователь из токена, роль `owner`, `id` и метку
    создания назначает сервер (201 для `POST`, 200 для `PATCH`)."""
    user_id = await make_user(app)
    other_id = await make_user(app)
    created_at = datetime.now(UTC) - timedelta(minutes=5)
    account_id = await make_account(app, owner_id=user_id, name="Наличные", created_at=created_at)
    headers = bearer_headers(token_for(user_id))
    forged = {
        "name": NEW_NAME,
        "owner_id": str(other_id),
        "role": "member",
        "id": str(uuid.uuid4()),
        "created_at": "2000-01-01T00:00:00Z",
    }
    assert uuid.UUID(forged["id"]) != account_id

    response = await send_name(client, method, account_id, headers=headers, json_body=forged)

    assert response.status_code == (201 if method == "post" else 200), (method, response.text)
    body = response.json()
    assert set(body) == RESPONSE_FIELDS
    assert body["name"] == NEW_NAME
    assert body["role"] == "owner"
    # Идентификатор и метку создания назначает сервер: значения из тела не использованы.
    assert body["id"] != forged["id"]
    assert body["created_at"] != forged["created_at"]
    assert await stored_owner_id(app, uuid.UUID(body["id"])) == user_id
    assert await stored_name(app, uuid.UUID(body["id"])) == NEW_NAME
    if method == "post":
        assert uuid.UUID(body["id"]) != account_id
        assert await account_count(app, user_id) == 2
    else:
        assert body["id"] == str(account_id)
        assert created_at_of(body) == created_at
        assert await account_count(app, user_id) == 1


# --- Порядок списка счетов; количество счетов; метка изменения ---


async def listed_ids(client: httpx.AsyncClient, headers: dict[str, str]) -> list[uuid.UUID]:
    response = await client.get(ACCOUNTS_PATH, headers=headers)
    assert response.status_code == 200
    return ids_of(response.json())


async def test_list_is_ordered_by_creation_time(app: FastAPI, client: httpx.AsyncClient) -> None:
    """Сценарий «По времени создания»: «Первый», «Второй», «Третий» — в порядке времени
    создания, даже если в базу они вставлены в обратном порядке."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    base = datetime.now(UTC) - timedelta(hours=1)
    for index, name in enumerate(reversed(["Первый", "Второй", "Третий"])):
        await make_account(
            app,
            owner_id=user_id,
            name=name,
            created_at=base + timedelta(minutes=2 - index),
        )

    listing = await client.get(ACCOUNTS_PATH, headers=headers)

    assert listing.status_code == 200
    assert [item["name"] for item in listing.json()] == ["Первый", "Второй", "Третий"]


async def test_accounts_with_equal_created_at_are_ordered_by_id(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Одинаковое время создания»: счета с равным `created_at` идут по
    возрастанию `id`, и два повторных запроса дают одинаковый порядок."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    moment = datetime.now(UTC) - timedelta(minutes=5)
    account_ids = [
        await make_account(app, owner_id=user_id, name=f"Одновременный {index}", created_at=moment)
        for index in range(3)
    ]

    first = await client.get(ACCOUNTS_PATH, headers=headers)
    second = await client.get(ACCOUNTS_PATH, headers=headers)

    assert ids_of(first.json()) == sorted(account_ids)
    assert first.json() == second.json()


async def test_fifty_accounts_are_created_and_listed(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Пятьдесят счетов»: количество счетов не ограничено — 50 ответов 201
    и 50 элементов в списке."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))

    responses = [
        await client.post(ACCOUNTS_PATH, json={"name": f"Счёт {index}"}, headers=headers)
        for index in range(50)
    ]

    assert [response.status_code for response in responses] == [201] * 50
    listed = await listed_ids(client, headers)
    assert len(listed) == 50
    assert sorted(listed) == sorted(uuid.UUID(response.json()["id"]) for response in responses)
    assert await account_count(app, user_id) == 50


async def stored_timestamps(
    app: FastAPI, account_id: uuid.UUID
) -> tuple[datetime, datetime] | None:
    """Метки счёта из базы — скалярным `SELECT` в новом сеансе."""
    async with app_session(app) as session:
        statement = select(Account.created_at, Account.updated_at).where(Account.id == account_id)
        row = (await session.execute(statement)).first()
    if row is None:
        return None
    created_at, updated_at = row
    return created_at, updated_at


async def test_rename_updates_updated_at_and_keeps_created_at(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    """Сценарий «Переименование обновляет метку изменения»: хранимая `created_at` прежняя,
    а хранимая `updated_at` — не раньше момента перед запросом и позже прежнего значения."""
    user_id = await make_user(app)
    headers = bearer_headers(token_for(user_id))
    an_hour_ago = datetime.now(UTC) - timedelta(hours=1)
    account_id = await make_account(app, owner_id=user_id, name="Наличные", created_at=an_hour_ago)
    # Обе метки — час назад: станет видно, что переименование обновляет только одну.
    async with app_session(app) as session:
        await session.execute(
            update(Account).where(Account.id == account_id).values(updated_at=an_hour_ago)
        )
        await session.commit()
    before = await stored_timestamps(app, account_id)
    assert before == (an_hour_ago, an_hour_ago)

    requested_at = datetime.now(UTC)
    response = await rename(client, account_id, headers)
    responded_at = datetime.now(UTC)

    after = await stored_timestamps(app, account_id)
    assert response.status_code == 200
    assert after is not None
    created_at, updated_at = after
    assert created_at == an_hour_ago
    assert updated_at.tzinfo is not None
    assert updated_at.utcoffset() == UTC_OFFSET
    assert requested_at <= updated_at <= responded_at
    assert updated_at > an_hour_ago
