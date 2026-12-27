"""Тесты неразглашения секретов — сценарии требования «Секреты не попадают в журналы и
ответы»: журнал сервиса и тела ошибок не содержат ключей, токенов и данных входа."""

import asyncio
import logging
import secrets
from collections.abc import Callable

import pytest
from aiogram.exceptions import TelegramNetworkError

from app.bot.handlers import LOGIN_APPROVED_TEXT, TOKEN_UNSUITABLE_TEXT
from app.core.config import DEV_JWT_SECRET, Settings
from app.core.request_limits import MAX_REQUEST_BODY_BYTES
from app.core.tokens import generate_token
from app.main import create_app
from app.models.account_invite import hash_invite_token
from tests.accounts import make_account
from tests.bot import ScriptedSession, start_update, wait_bot_ready
from tests.helpers import TEST_BOT_TOKEN, TEST_JWT_SECRET, Api, rendered_log, running
from tests.sharing import JOIN_PATH, make_invite
from tests.telegram import (
    POLL_PATH,
    TELEGRAM_PATH,
    bearer_headers,
    claim_login,
    create_login_request,
    log_in,
    make_token,
    make_user,
    now,
    tamper_signature,
    token_for,
    unique_telegram_id,
)

DEV_PATH = "/api/auth/dev"
ME_PATH = "/api/me"
# Отправитель `/start` — тот же аккаунт, что и успешный вход: его имя и идентификатор
# приходят из сообщения бота и не должны попадать в журнал.
FIRST_NAME, LAST_NAME = "Иван", "Петров"
NAME = f"{FIRST_NAME} {LAST_NAME}"
# Сообщение сетевой ошибки, с которой aiogram отвечает на запрос к недоступному Bot API.
NETWORK_ERROR = "ClientConnectorError: Cannot connect to host api.telegram.org:443 ssl:default"
WAIT_TIMEOUT_SECONDS = 3.0

# Значения, непригодные для `prod`: в сообщении об отказе их быть не должно.
UNFIT_PROD_SECRETS = [
    ("jwt_secret", lambda: secrets.token_hex(8), "JWT_SECRET слишком короткий"),
    ("jwt_secret", lambda: DEV_JWT_SECRET, "JWT_SECRET совпадает с открытым ключом разработки"),
    ("jwt_secret", lambda: TEST_JWT_SECRET, "JWT_SECRET совпадает с открытым ключом разработки"),
    (
        "telegram_bot_token",
        lambda: secrets.token_hex(8),
        "TELEGRAM_BOT_TOKEN имеет неверный формат",
    ),
]


async def wait_bot_replies(session: ScriptedSession, count: int) -> None:
    """Ждёт, пока бот отправит `count` сообщений; по истечении времени — отказ теста."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + WAIT_TIMEOUT_SECONDS
    while len(session.called("sendMessage")) < count:
        assert loop.time() < deadline, "бот не ответил за отведённое время"
        await asyncio.sleep(0.01)


async def test_failed_and_successful_attempts_leak_nothing_to_logs_or_responses(
    bot_api: ScriptedSession, api: Api, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Серия неудачных попыток»: запросы токена с неизвестным `login_token` и с
    неверным `secret`, успешный вход, `/start` с неизвестным токеном, неудачное
    подключение к Bot API и `GET /api/me` с неверным токеном — записи журнала собраны
    на уровне DEBUG.

    Неверные токены — настоящие JWT: просроченный и с изменённой подписью. Мусор вместо
    токена не доказал бы, что журнал не содержит сам токен: у него нет структуры, по
    которой отказ разбирается.

    Подтверждение и отказ бота идут настоящим опросом: обновления `/start` доставляет
    подменённый Bot API, как сервер Telegram. Первое подключение к Bot API обрывается
    сетевой ошибкой — среда выполнения пишет её класс в журнал и повторяет подключение.
    """
    telegram_id = unique_telegram_id()
    unknown_token, wrong_secret = generate_token(), generate_token()
    bot_api.script("deleteWebhook", lambda method: TelegramNetworkError(method, NETWORK_ERROR))

    async with api(telegram_bot_updates="polling") as (app, client):
        # Сборка приложения задаёт уровень журнала `app` (`_configure_logging`), поэтому
        # журнал собирается только после неё.
        with caplog.at_level(logging.DEBUG, logger="app"):
            # Пока опрос не идёт, создание запроса отвечает 503 — и ничего не создаёт.
            unavailable = await create_login_request(client)
            await wait_bot_ready(app)
            request = await create_login_request(client)
            created = request.json()
            login_token, secret = created["login_token"], created["secret"]
            unknown = await claim_login(client, unknown_token, secret)
            wrong = await claim_login(client, login_token, wrong_secret)
            bot_api.push_update(
                start_update(
                    unknown_token,
                    user_id=telegram_id,
                    first_name=FIRST_NAME,
                    last_name=LAST_NAME,
                )
            )
            await wait_bot_replies(bot_api, 1)
            bot_api.push_update(
                start_update(
                    login_token, user_id=telegram_id, first_name=FIRST_NAME, last_name=LAST_NAME
                )
            )
            await wait_bot_replies(bot_api, 2)
            login = await claim_login(client, login_token, secret)
            token = login.json()["access_token"]
            user_id = login.json()["user"]["id"]
            rejected_tokens = {
                "garbage": "not-a-token",
                "expired": make_token(user_id, issued_at=now() - 7200, lifetime=3600),
                "tampered": tamper_signature(token),
            }
            rejected_requests = [
                await client.get(ME_PATH, headers=bearer_headers(rejected))
                for rejected in rejected_tokens.values()
            ]
            stub = await client.post(DEV_PATH, json={"telegram_id": telegram_id})
            oversized = [
                await client.post(path, content=b"x" * (MAX_REQUEST_BODY_BYTES + 1))
                for path in (TELEGRAM_PATH, POLL_PATH)
            ]

    assert [response.status_code for response in (unavailable, unknown, wrong, login, stub)] == [
        503,
        410,
        410,
        200,
        404,
    ]
    assert [response.status_code for response in oversized] == [413, 413]
    assert [response.status_code for response in rejected_requests] == [401] * len(rejected_tokens)
    assert bot_api.sent_texts() == [TOKEN_UNSUITABLE_TEXT, LOGIN_APPROVED_TEXT]
    log = rendered_log(caplog)
    # Отказы действительно попали в журнал — классами ошибок, а не данными: сбой
    # подключения к Bot API и отклонённые токены доступа.
    assert "TelegramNetworkError" in log
    assert "ExpiredSignatureError" in log
    assert "InvalidSignatureError" in log
    error_bodies = "".join(
        response.text
        for response in (unavailable, unknown, wrong, *rejected_requests, stub, *oversized)
    )

    # Ни одно из этих значений — ни в одной записи журнала, ни в одном теле отказа.
    hidden = (
        TEST_BOT_TOKEN,
        TEST_JWT_SECRET,
        DEV_JWT_SECRET,
        token,
        login_token,
        secret,
        unknown_token,
        wrong_secret,
        NAME,
        str(telegram_id),
    )
    for value in hidden:
        assert value not in log, "секрет в журнале"
        assert value not in error_bodies, "секрет в теле ответа с ошибкой"
    assert [response.json() for response in oversized] == [
        {"detail": "Тело запроса превышает 64 КиБ"}
    ] * 2
    # Ни один из отвергнутых токенов не попал в журнал — ни целиком, ни частью
    # (заголовок, полезная нагрузка, подпись): залогировать его означало бы выдать
    # чужую учётную запись — токен можно предъявить снова, пока не истёк срок.
    for rejected in rejected_tokens.values():
        assert rejected not in log
        for segment in rejected.split("."):
            assert segment not in log
    # Успешные ответы содержат ровно предназначенное: создание запроса — токен и секрет
    # запроса, получение токена — токен доступа и открытые данные пользователя; ни в одном
    # из них нет ключей и токена бота, а ответ получения токена не повторяет значения запроса.
    assert login_token in request.text
    assert secret in request.text
    assert token in login.text
    for value in (TEST_BOT_TOKEN, TEST_JWT_SECRET, DEV_JWT_SECRET, login_token, secret):
        assert value not in login.text
    for value in (TEST_BOT_TOKEN, TEST_JWT_SECRET, DEV_JWT_SECRET):
        assert value not in request.text


async def test_sqlite_driver_debug_log_does_not_carry_query_parameters(
    bot_api: ScriptedSession, api: Api, caplog: pytest.LogCaptureFixture
) -> None:
    """Драйвер `aiosqlite` пишет каждый выполняемый оператор вместе с параметрами на уровне
    DEBUG — в обход `hide_parameters` движка: в параметрах оказываются хеш токена
    приглашения, имена пользователей и идентификаторы Telegram. Даже при корневом журнале
    на уровне DEBUG записей драйвера нет, и ни одно из этих значений не попадает в
    журнал."""
    telegram_id = unique_telegram_id()
    async with api(telegram_bot_updates="polling") as (app, client):
        owner_id, member_id = await make_user(app), await make_user(app)
        account_id = await make_account(app, owner_id=owner_id)
        _, token_value = await make_invite(app, account_id=account_id, created_by=owner_id)

        with caplog.at_level(logging.DEBUG):  # корневой журнал — на DEBUG, как при basicConfig
            login = await log_in(
                app, client, telegram_id=telegram_id, first_name="Логгер", last_name=None
            )
            joined = await client.post(
                JOIN_PATH, json={"token": token_value}, headers=bearer_headers(token_for(member_id))
            )

    assert (login.status_code, joined.status_code) == (200, 200), (login.text, joined.text)
    assert [record.name for record in caplog.records if record.name.startswith("aiosqlite")] == []
    log = rendered_log(caplog)
    for value in (str(telegram_id), "Логгер", token_value, hash_invite_token(token_value)):
        assert value not in log


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    UNFIT_PROD_SECRETS,
    ids=["short-jwt-secret", "development-key", "test-key", "malformed-bot-token"],
)
async def test_startup_refusal_names_variable_but_never_the_secret(
    make_settings: Callable[..., Settings],
    caplog: pytest.LogCaptureFixture,
    field: str,
    value: Callable[[], str],
    reason: str,
) -> None:
    """Сообщение об отказе запуска в `prod` называет переменную, но не содержит её значения —
    ни в тексте ошибки, ни в записи журнала."""
    secret = value()
    overrides: dict[str, object] = {
        "app_env": "prod",
        "cors_origins": "https://app.example",
        "jwt_secret": secrets.token_hex(32),
        "telegram_bot_token": TEST_BOT_TOKEN,
        field: secret,
    }
    app = create_app(make_settings(**overrides))

    with caplog.at_level(logging.DEBUG, logger="app"), pytest.raises(ValueError) as error:
        async with running(app):
            pass

    message = str(error.value)
    assert reason in message
    assert secret not in message
    log = rendered_log(caplog)
    assert "Запуск остановлен" in log
    assert reason in log
    assert secret not in log
    assert TEST_BOT_TOKEN not in log
    assert str(overrides["jwt_secret"]) not in log
