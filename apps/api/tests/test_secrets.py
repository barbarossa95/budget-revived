"""Тесты неразглашения секретов — сценарии требования «Секреты не попадают в журналы и
ответы»: журнал сервиса и тела ошибок не содержат ключей, токенов и данных входа."""

import logging
import secrets
from collections.abc import Callable

import httpx
import pytest

from app.core.config import DEV_JWT_SECRET, Settings
from app.core.request_limits import MAX_REQUEST_BODY_BYTES
from app.main import create_app
from tests.helpers import TEST_BOT_TOKEN, TEST_JWT_SECRET, running
from tests.telegram import field_values, make_init_data, now, tamper_hash, unique_telegram_id

TELEGRAM_PATH = "/api/auth/telegram"
DEV_PATH = "/api/auth/dev"
ME_PATH = "/api/me"
# Значения, непригодные для `prod`: в сообщении об отказе их быть не должно.
UNFIT_PROD_SECRETS = [
    ("jwt_secret", lambda: secrets.token_hex(8), "JWT_SECRET слишком короткий"),
    ("jwt_secret", lambda: DEV_JWT_SECRET, "JWT_SECRET совпадает с открытым ключом разработки"),
    (
        "telegram_bot_token",
        lambda: secrets.token_hex(8),
        "TELEGRAM_BOT_TOKEN имеет неверный формат",
    ),
]


def rendered_log(caplog: pytest.LogCaptureFixture) -> str:
    """Все записи журнала в том виде, в каком их выводит обработчик, — вместе с трейсбеками."""
    return "".join(f"{caplog.handler.format(record)}\n" for record in caplog.records)


async def test_failed_and_successful_attempts_leak_nothing_to_logs_or_responses(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Серия неудачных попыток»: вход с испорченной подписью, вход с устаревшими
    данными, успешный вход и `GET /api/me` с неверным токеном — записи журнала собраны
    на уровне DEBUG."""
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
        me = await client.get(ME_PATH, headers={"Authorization": "Bearer not-a-token"})
        stub = await client.post(DEV_PATH, json={"telegram_id": telegram_id})
        oversized = await client.post(TELEGRAM_PATH, content=b"x" * (MAX_REQUEST_BODY_BYTES + 1))

    assert [response.status_code for response in (tampered, stale, login, me, stub, oversized)] == [
        401,
        401,
        200,
        401,
        404,
        413,
    ]
    log = rendered_log(caplog)
    # Отказы действительно попали в журнал — кодами причин, а не данными.
    assert "invalid_signature" in log
    assert "expired" in log
    error_bodies = "".join(response.text for response in (tampered, stale, me, stub, oversized))

    for secret in (TEST_BOT_TOKEN, TEST_JWT_SECRET, DEV_JWT_SECRET, token, *sent.values(), *hashes):
        assert secret not in log, "секрет в журнале"
        assert secret not in error_bodies, "секрет в теле ответа с ошибкой"
    # Успешный ответ содержит только токен доступа и открытые данные пользователя.
    for value in (TEST_BOT_TOKEN, TEST_JWT_SECRET, DEV_JWT_SECRET, *sent.values(), *hashes):
        assert value not in login.text
    assert token in login.text


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    UNFIT_PROD_SECRETS,
    ids=["short-jwt-secret", "development-key", "malformed-bot-token"],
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
