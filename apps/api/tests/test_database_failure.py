"""Тесты отказа базы данных на маршрутах входа, `/api/me`, `/api/accounts`, присоединения
по приглашению и операций счёта: клиент получает общий 500, а журнал и трейсбек сервера —
только класс ошибки, без параметров SQL (имени пользователя, идентификатора Telegram,
идентификатора пользователя в базе, токена приглашения, идентификаторов счёта)."""

import logging
import traceback
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from app.api.auth import UserWriteError
from app.core.config import DEV_JWT_SECRET, TEST_JWT_SECRET
from app.main import INTERNAL_SERVER_ERROR_DETAIL, create_app
from app.models.account import Account
from app.models.account_invite import generate_invite_token, hash_invite_token
from app.models.telegram_login_request import ApproveOutcome
from app.models.user import upsert_user
from tests.bot import wait_bot_ready
from tests.helpers import (
    BASE_URL,
    app_session,
    make_test_settings,
    rendered_log,
    run_alembic,
    running,
    sqlite_rows,
    sqlite_url,
)
from tests.operations import operations_path
from tests.telegram import (
    approve_login,
    bearer_headers,
    claim_login,
    create_login_request,
    log_in,
    make_token,
    now,
    unique_telegram_id,
)

POLL_PATH = "/api/auth/telegram/poll"
DEV_PATH = "/api/auth/dev"
ME_PATH = "/api/me"
ACCOUNTS_PATH = "/api/accounts"
JOIN_PATH = "/api/invites/join"
INTERNAL_SERVER_ERROR_BODY = {"detail": INTERNAL_SERVER_ERROR_DETAIL}
NAME = "Аполлинарий"
LAST_NAME = "Петров"
# То, чего не должно быть в журнале и в трейсбеке при сбое базы на пути входа.
LOGIN_INTERNALS = (NAME, LAST_NAME, "[parameters:", "INSERT", "SELECT", "[SQL:")
# Оба маршрута входа выдают токен одной функцией (`issue_token`) — отказ базы
# обрабатывается одинаково. `telegram` — получение токена по запросу (`/poll`): создание
# и подтверждение запроса базу не ломают, ошибку даёт запись пользователя.
LOGIN_ROUTES = ["telegram", "dev-stub"]
LOGIN_PATHS = {"telegram": POLL_PATH, "dev-stub": DEV_PATH}
# Фабрика приложений с пустой базой (фикстура `make_app_with_unmigrated_database`).
AppFactory = Callable[..., FastAPI]


@pytest.fixture
def make_app_with_unmigrated_database(tmp_path: Path) -> AppFactory:
    """Фабрика приложений с пустым файлом базы: миграции не применялись, таблицы `users`
    нет. Первое же обращение к ней — ошибка SQLAlchemy (`no such table: users`)."""

    def factory(**overrides: object) -> FastAPI:
        settings = make_test_settings(
            database_url=sqlite_url(tmp_path / "empty" / "app.db"), **overrides
        )
        return create_app(settings)

    return factory


@pytest.fixture
def make_app_without_users_table(tmp_path: Path) -> AppFactory:
    """Фабрика приложений с базей, в которой нет таблицы `users`: схема доведена до
    головы, затем таблица удалена. Для заглушки входа это та же ошибка, что и в пустой
    базе, а для входа через Telegram создание и подтверждение запроса проходят, и ошибку
    SQLAlchemy (`no such table: users`) даёт именно запись пользователя при получении
    токена."""
    database_file = tmp_path / "no-users" / "app.db"
    url = sqlite_url(database_file)
    assert run_alembic(url, "upgrade", "head").returncode == 0
    sqlite_rows(database_file, "DROP TABLE users")

    def factory(**overrides: object) -> FastAPI:
        settings = make_test_settings(database_url=url, **overrides)
        return create_app(settings)

    return factory


@asynccontextmanager
async def client_of(
    app: FastAPI, *, raise_app_exceptions: bool
) -> AsyncIterator[httpx.AsyncClient]:
    """HTTP-клиент как у реального сервера.

    `raise_app_exceptions=False`: ответ 500 формирует приложение, исключение в тест не
    попадает. `True`: исключение переподнимается — так его получает ASGI-сервер, чтобы
    написать трейсбек.
    """
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=raise_app_exceptions)
    async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
        yield client


def app_for_login_route(factory: AppFactory, route: str) -> FastAPI:
    """Приложение маршрута входа. Заглушка собирается с ней включённой (`APP_ENV=dev`);
    для входа через Telegram включён опрос сообщений (сессия Bot API подменена): создание
    и подтверждение запроса должны пройти, ошибку даёт только запись пользователя."""
    if route == "telegram":
        return factory(telegram_bot_updates="polling")
    return factory(**{"app_env": "dev", "dev_auth_enabled": True})


async def login(
    app: FastAPI, client: httpx.AsyncClient, route: str, *, telegram_id: int, name: str
) -> httpx.Response:
    """Действительный запрос входа: для входа через Telegram — создание запроса,
    подтверждение аккаунтом и получение токена по запросу; для заглушки — тело заглушки."""
    if route == "telegram":
        return await log_in(
            app, client, telegram_id=telegram_id, first_name=name, last_name=LAST_NAME
        )
    return await client.post(
        DEV_PATH, json={"telegram_id": telegram_id, "name": f"{name} {LAST_NAME}"}
    )


@pytest.mark.parametrize("route", LOGIN_ROUTES)
async def test_login_fails_with_generic_500_and_logs_only_the_error_class(
    make_app_without_users_table: AppFactory,
    caplog: pytest.LogCaptureFixture,
    route: str,
) -> None:
    """Сценарий «База недоступна при входе»: база не даёт записать пользователя, а браузер
    запрашивает токен по подтверждённому запросу с действительными `login_token` и
    `secret` (заглушка — с действительным телом): ответ — общий 500 без внутренних
    сведений, а в журнале — только класс ошибки. Сообщение ошибки SQLAlchemy содержит
    текст оператора с параметрами (имя пользователя, идентификатор Telegram) — оно не
    попадает в журнал."""
    app = app_for_login_route(make_app_without_users_table, route)
    telegram_id = unique_telegram_id()
    path = LOGIN_PATHS[route]
    async with running(app):
        with caplog.at_level(logging.DEBUG, logger="app"):
            async with client_of(app, raise_app_exceptions=False) as client:
                response = await login(app, client, route, telegram_id=telegram_id, name=NAME)

    assert response.status_code == 500
    assert response.json() == INTERNAL_SERVER_ERROR_BODY
    # Причина видна в журнале — классом ошибки, двумя строками ERROR: маршрут и общий
    # обработчик необработанных исключений.
    errors = [
        record.getMessage()
        for record in caplog.records
        if record.name.startswith("app") and record.levelno == logging.ERROR
    ]
    assert errors == [
        "Не удалось сохранить пользователя при входе: OperationalError",
        f"Необработанное исключение при обработке POST {path}: "
        "UserWriteError: Не удалось сохранить пользователя",
    ]
    log = rendered_log(caplog)
    for internal in (*LOGIN_INTERNALS, str(telegram_id)):
        assert internal not in log, internal


@pytest.mark.parametrize("route", LOGIN_ROUTES)
async def test_server_traceback_of_the_login_failure_hides_the_database_error(
    make_app_without_users_table: AppFactory,
    caplog: pytest.LogCaptureFixture,
    route: str,
) -> None:
    """Трейсбек, который ASGI-сервер пишет для необработанного исключения, не содержит
    исходной ошибки SQLAlchemy: она подавлена (`raise … from None`)."""
    app = app_for_login_route(make_app_without_users_table, route)
    telegram_id = unique_telegram_id()
    async with (
        running(app),
        client_of(app, raise_app_exceptions=True) as client,
    ):
        with pytest.raises(UserWriteError) as error:
            await login(app, client, route, telegram_id=telegram_id, name=NAME)

    failure = error.value
    assert failure.__cause__ is None
    assert failure.__suppress_context__ is True
    # Так сервер записывает сбой: сообщение с полной информацией об исключении. Записи
    # самого приложения (они проверены предыдущим тестом) в расчёт не берутся.
    caplog.clear()
    with caplog.at_level(logging.ERROR):
        logging.getLogger("uvicorn.error").error("Exception in ASGI application", exc_info=failure)
    log = rendered_log(caplog)

    assert "Traceback" in log
    assert "UserWriteError" in log
    assert "".join(traceback.format_exception(failure)) in log
    for internal in (*LOGIN_INTERNALS, str(telegram_id), "OperationalError"):
        assert internal not in log, internal


async def test_failed_token_issue_leaves_the_login_request_approved(
    make_app_without_users_table: AppFactory,
) -> None:
    """Потребление запроса и запись пользователя фиксируются одной транзакцией: сбой базы
    при записи пользователя откатывает и потребление, поэтому запрос остаётся
    подтверждённым и невостребованным — повторный опрос снова доходит до записи
    пользователя (500), а не получает 410, как по израсходованному запросу."""
    app = app_for_login_route(make_app_without_users_table, "telegram")
    async with (
        running(app),
        client_of(app, raise_app_exceptions=False) as client,
    ):
        await wait_bot_ready(app)
        created = (await create_login_request(client)).json()
        approved = await approve_login(
            app,
            created["login_token"],
            telegram_id=unique_telegram_id(),
            first_name=NAME,
            last_name=LAST_NAME,
        )
        failed = await claim_login(client, created["login_token"], created["secret"])
        again = await claim_login(client, created["login_token"], created["secret"])

    assert approved is ApproveOutcome.APPROVED
    assert failed.status_code == 500
    assert again.status_code == 500
    assert again.json() == INTERNAL_SERVER_ERROR_BODY


async def test_me_on_failing_database_logs_no_statement_parameters(
    make_app_with_unmigrated_database: AppFactory, caplog: pytest.LogCaptureFixture
) -> None:
    """Путь, где ошибка базы не оборачивается (`GET /api/me`): общий обработчик журналирует
    сообщение SQLAlchemy целиком, и параметры оператора не попадают в него только потому,
    что движок создан со скрытием параметров (`hide_parameters`)."""
    app = make_app_with_unmigrated_database()
    user_id = uuid.uuid4()
    token = make_token(str(user_id), issued_at=now(), lifetime=3600)
    async with running(app):
        with caplog.at_level(logging.DEBUG, logger="app"):
            async with client_of(app, raise_app_exceptions=False) as client:
                response = await client.get(ME_PATH, headers=bearer_headers(token))

    assert response.status_code == 500
    assert response.json() == INTERNAL_SERVER_ERROR_BODY
    log = rendered_log(caplog)
    # Причина видна (классом и текстом оператора без значений); идентификатор
    # пользователя — в любом виде — и параметры оператора в журнале отсутствуют.
    assert "OperationalError" in log
    assert "FROM users" in log
    assert "[SQL parameters hidden due to hide_parameters=True]" in log
    for internal in (str(user_id), user_id.hex, token, "[parameters:"):
        assert internal not in log, internal


async def test_accounts_on_database_without_accounts_table_logs_no_statement_parameters(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Таблица счетов недоступна» (требование «Сбой базы не раскрывает данные
    счетов»): база доведена только до ревизии `users` — реальный случай, когда существующая
    база разработки не доведена до новой миграции. `GET /api/accounts` с действительным
    токеном отвечает общим 500, а в журнале есть класс ошибки и отметка о скрытых
    параметрах, но нет значений параметров оператора, токена и ключей."""
    url = sqlite_url(tmp_path / "users-only" / "app.db")
    assert run_alembic(url, "upgrade", "6d152799b612").returncode == 0
    app = create_app(make_test_settings(database_url=url))
    async with running(app):
        async with app_session(app) as session:
            user_id = await upsert_user(
                session, telegram_id=unique_telegram_id(), name=f"{NAME} {LAST_NAME}"
            )
            await session.commit()
        token = make_token(str(user_id), issued_at=now(), lifetime=3600)
        with caplog.at_level(logging.DEBUG, logger="app"):
            async with client_of(app, raise_app_exceptions=False) as client:
                response = await client.get(ACCOUNTS_PATH, headers=bearer_headers(token))

    assert response.status_code == 500
    assert response.json() == INTERNAL_SERVER_ERROR_BODY
    log = rendered_log(caplog)
    # Причина видна — классом ошибки и текстом оператора без значений: таблицы нет.
    assert "OperationalError" in log
    assert "no such table: accounts" in log
    assert "[SQL parameters hidden due to hide_parameters=True]" in log
    for internal in (
        token,
        str(user_id),
        user_id.hex,
        "[parameters:",
        NAME,
        LAST_NAME,
        TEST_JWT_SECRET,
        DEV_JWT_SECRET,
    ):
        assert internal not in log, internal


async def test_join_on_database_without_invites_table_logs_no_token(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Таблица приглашений недоступна» (требование «Сбой базы на маршрутах
    совместного доступа не раскрывает токен»): база доведена только до ревизии счетов —
    реальный случай, когда существующая база разработки не доведена до новой миграции.
    `POST /api/invites/join` с действительным токеном доступа отвечает общим 500, а в
    журнале есть класс ошибки и отметка о скрытых параметрах, но нет токена приглашения,
    его хеша, токена доступа и идентификатора пользователя."""
    url = sqlite_url(tmp_path / "accounts-only" / "app.db")
    assert run_alembic(url, "upgrade", "fb07b37c0154").returncode == 0
    app = create_app(make_test_settings(database_url=url))
    async with running(app):
        async with app_session(app) as session:
            user_id = await upsert_user(
                session, telegram_id=unique_telegram_id(), name=f"{NAME} {LAST_NAME}"
            )
            await session.commit()
        token = make_token(str(user_id), issued_at=now(), lifetime=3600)
        invite_token = generate_invite_token()
        with caplog.at_level(logging.DEBUG, logger="app"):
            async with client_of(app, raise_app_exceptions=False) as client:
                response = await client.post(
                    JOIN_PATH, json={"token": invite_token}, headers=bearer_headers(token)
                )

    assert response.status_code == 500
    assert response.json() == INTERNAL_SERVER_ERROR_BODY
    log = rendered_log(caplog)
    # Причина видна — классом ошибки и текстом оператора без значений: таблицы нет.
    assert "OperationalError" in log
    assert "no such table: account_invites" in log
    assert "[SQL parameters hidden due to hide_parameters=True]" in log
    for secret in (invite_token, hash_invite_token(invite_token), token):
        assert secret not in log
        assert secret not in response.text
    for internal in (str(user_id), user_id.hex, "[parameters:", NAME, LAST_NAME):
        assert internal not in log, internal


async def test_operations_on_database_without_operations_table_log_no_statement_parameters(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Таблица операций недоступна» (требование «Сбой базы не раскрывает данные
    операций»): база доведена только до ревизии совместного доступа — реальный случай, когда
    существующая база разработки не доведена до новой миграции. Список операций счёта с
    действительным токеном отвечает общим 500, а в журнале есть класс ошибки и отметка о
    скрытых параметрах, но нет значений параметров оператора — идентификатора пользователя, —
    токена, ключей и имён. (Идентификатор счёта — часть адреса запроса; адрес общий обработчик
    и журнал доступа записывают для любого маршрута.)"""
    url = sqlite_url(tmp_path / "sharing-only" / "app.db")
    assert run_alembic(url, "upgrade", "64e64c716a22").returncode == 0
    app = create_app(make_test_settings(database_url=url))
    async with running(app):
        async with app_session(app) as session:
            user_id = await upsert_user(
                session, telegram_id=unique_telegram_id(), name=f"{NAME} {LAST_NAME}"
            )
            account = Account(name="Семейный", owner_id=user_id)
            session.add(account)
            await session.commit()
            account_id = account.id
        token = make_token(str(user_id), issued_at=now(), lifetime=3600)
        with caplog.at_level(logging.DEBUG, logger="app"):
            async with client_of(app, raise_app_exceptions=False) as client:
                response = await client.get(
                    operations_path(account_id), headers=bearer_headers(token)
                )

    assert response.status_code == 500
    assert response.json() == INTERNAL_SERVER_ERROR_BODY
    log = rendered_log(caplog)
    # Причина видна — классом ошибки и текстом оператора без значений: таблицы нет.
    assert "OperationalError" in log
    assert "no such table: operations" in log
    assert "[SQL parameters hidden due to hide_parameters=True]" in log
    for internal in (
        token,
        str(user_id),
        user_id.hex,
        "[parameters:",
        NAME,
        LAST_NAME,
        "Семейный",
        TEST_JWT_SECRET,
        DEV_JWT_SECRET,
    ):
        assert internal not in log, internal
