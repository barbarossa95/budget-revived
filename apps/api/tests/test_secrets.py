"""Тесты неразглашения секретов — сценарии требования «Секреты не попадают в журналы и
ответы»: журнал сервиса и тела ошибок не содержат ключей, токенов и данных входа."""

import logging
import secrets
from collections.abc import Callable

import httpx
import pytest
from fastapi import FastAPI

from app.core.config import DEV_JWT_SECRET, Settings
from app.core.request_limits import MAX_REQUEST_BODY_BYTES
from app.main import create_app
from app.models.account_invite import hash_invite_token
from tests.accounts import make_account
from tests.helpers import TEST_BOT_TOKEN, TEST_JWT_SECRET, rendered_log, running
from tests.sharing import JOIN_PATH, make_invite
from tests.telegram import (
    bearer_headers,
    field_values,
    make_init_data,
    make_token,
    make_user,
    now,
    tamper_hash,
    tamper_signature,
    token_for,
    unique_telegram_id,
)

TELEGRAM_PATH = "/api/auth/telegram"
DEV_PATH = "/api/auth/dev"
ME_PATH = "/api/me"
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


async def test_failed_and_successful_attempts_leak_nothing_to_logs_or_responses(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Серия неудачных попыток»: вход с испорченной подписью, вход с устаревшими
    данными, успешный вход и `GET /api/me` с неверным токеном — записи журнала собраны
    на уровне DEBUG.

    Неверные токены — настоящие JWT: просроченный и с изменённой подписью. Мусор вместо
    токена не доказал бы, что журнал не содержит сам токен: у него нет структуры, по
    которой отказ разбирается.
    """
    telegram_id = unique_telegram_id()
    sent = {
        "tampered": tamper_hash(make_init_data(telegram_id=telegram_id, auth_date=now())),
        "stale": make_init_data(telegram_id=telegram_id, auth_date=now() - 90000),
        "valid": make_init_data(
            telegram_id=telegram_id, first_name="Иван", last_name="Петров", auth_date=now()
        ),
    }
    hashes = [value for init_data in sent.values() for value in field_values(init_data, "hash")]

    with caplog.at_level(logging.DEBUG, logger="app"):
        tampered = await client.post(TELEGRAM_PATH, json={"init_data": sent["tampered"]})
        stale = await client.post(TELEGRAM_PATH, json={"init_data": sent["stale"]})
        login = await client.post(TELEGRAM_PATH, json={"init_data": sent["valid"]})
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
        oversized = await client.post(TELEGRAM_PATH, content=b"x" * (MAX_REQUEST_BODY_BYTES + 1))

    assert [response.status_code for response in (tampered, stale, login, stub, oversized)] == [
        401,
        401,
        200,
        404,
        413,
    ]
    assert [response.status_code for response in rejected_requests] == [401] * len(rejected_tokens)
    log = rendered_log(caplog)
    # Отказы действительно попали в журнал — кодами причин и классами ошибок, а не данными.
    assert "invalid_signature" in log
    assert "expired" in log
    assert "ExpiredSignatureError" in log
    assert "InvalidSignatureError" in log
    error_bodies = "".join(
        response.text for response in (tampered, stale, *rejected_requests, stub, oversized)
    )

    for secret in (TEST_BOT_TOKEN, TEST_JWT_SECRET, DEV_JWT_SECRET, token, *sent.values(), *hashes):
        assert secret not in log, "секрет в журнале"
        assert secret not in error_bodies, "секрет в теле ответа с ошибкой"
    # Ни один из отвергнутых токенов не попал в журнал — ни целиком, ни частью
    # (заголовок, полезная нагрузка, подпись): залогировать его означало бы выдать
    # чужую учётную запись — токен можно предъявить снова, пока не истёк срок.
    for rejected in rejected_tokens.values():
        assert rejected not in log
        for segment in rejected.split("."):
            assert segment not in log
    # Успешный ответ содержит только токен доступа и открытые данные пользователя.
    for value in (TEST_BOT_TOKEN, TEST_JWT_SECRET, DEV_JWT_SECRET, *sent.values(), *hashes):
        assert value not in login.text
    assert token in login.text


async def test_sqlite_driver_debug_log_does_not_carry_query_parameters(
    app: FastAPI, client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """Драйвер `aiosqlite` пишет каждый выполняемый оператор вместе с параметрами на уровне
    DEBUG — в обход `hide_parameters` движка: в параметрах оказываются хеш токена
    приглашения, имена пользователей и идентификаторы Telegram. Даже при корневом журнале
    на уровне DEBUG записей драйвера нет, и ни одно из этих значений не попадает в
    журнал."""
    telegram_id = unique_telegram_id()
    owner_id, member_id = await make_user(app), await make_user(app)
    account_id = await make_account(app, owner_id=owner_id)
    _, token_value = await make_invite(app, account_id=account_id, created_by=owner_id)

    with caplog.at_level(logging.DEBUG):  # корневой журнал — на DEBUG, как при basicConfig
        login = await client.post(
            TELEGRAM_PATH,
            json={
                "init_data": make_init_data(
                    telegram_id=telegram_id, first_name="Логгер", auth_date=now()
                )
            },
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
