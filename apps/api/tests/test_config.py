"""Тесты настроек приложения."""

import logging
import secrets
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.engine import make_url

from app.core import config
from app.core.config import (
    API_DIR,
    DEFAULT_CORS_ORIGINS,
    DEFAULT_INVITE_EXPIRES_SECONDS,
    DEFAULT_JWT_EXPIRES_SECONDS,
    DEFAULT_TELEGRAM_LOGIN_REQUEST_TTL_SECONDS,
    DEV_JWT_SECRET,
    MIN_JWT_SECRET_LENGTH,
    Settings,
    anchor_sqlite_path,
    tooling_settings,
)
from app.core.db import Database
from app.main import create_app
from tests.helpers import (
    TEST_BOT_TOKEN,
    TEST_JWT_SECRET,
    app_session,
    load_settings,
    running,
    sqlite_url,
)

ENV_VARS = (
    "APP_ENV",
    "DATABASE_URL",
    "CORS_ORIGINS",
    "LOG_LEVEL",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_BOT_UPDATES",
    "TELEGRAM_LOGIN_REQUEST_TTL_SECONDS",
    "JWT_SECRET",
    "JWT_EXPIRES_SECONDS",
    "INVITE_EXPIRES_SECONDS",
    "DEV_AUTH_ENABLED",
)

# Недопустимые источники и фрагмент сообщения об ошибке, который называет виновника.
INVALID_ORIGINS = [
    ("*", "'*'"),
    ("https://app.example,*", "'*'"),
    ('["https://app.example", "*"]', "'*'"),
    ("http://localhost:5173/", "'http://localhost:5173/'"),
    ("http://localhost:5173/?", "'http://localhost:5173/?'"),
    ("javascript:alert(1)", "javascript:alert(1)"),
    ("null", "'null'"),
    ("https://*.example.com", "'https://*.example.com'"),
    ("https://app.example/path", "'https://app.example/path'"),
    ("https://app.example?x=1", "'https://app.example?x=1'"),
    ("app.example", "'app.example'"),
    ("localhost:5173", "'localhost:5173'"),
    ("ftp://app.example", "'ftp://app.example'"),
    ("https://user@app.example", "'https://user@app.example'"),
]
VALID_ORIGINS = [
    "http://localhost:5173",
    "https://app.example",
    "https://app.example:8443",
    "http://127.0.0.1:3000",
    "http://[::1]:5173",
    "http://[fd00::1]",
]
# Схема и хост регистронезависимы: источник приводится к тому виду, в котором его
# присылает браузер. Порт не меняется.
NORMALIZED_ORIGINS = [
    ("http://LocalHost:5173", "http://localhost:5173"),
    ("HTTP://localhost:5173", "http://localhost:5173"),
    ("HTTPS://app.example", "https://app.example"),
    ("https://APP.Example:8443", "https://app.example:8443"),
    ("http://[FD00::1]:5173", "http://[fd00::1]:5173"),
]
# Адреса базы в памяти в виде URI SQLite. Параметр `uri=true` обязателен: без него
# драйвер считает всё имя именем файла.
SHARED_MEMORY_URL = "sqlite+aiosqlite:///file::memory:?cache=shared&uri=true"
IN_MEMORY_URLS = [
    SHARED_MEMORY_URL,
    "sqlite+aiosqlite:///file:app.db?mode=memory&uri=true",
    "sqlite+aiosqlite:///file:app.db?mode=memory&cache=shared&uri=true",
]
# Без `uri=true` драйвер не трактует адрес как URI, но и пути, который стоило бы
# привязывать к `apps/api`, в нём нет — он тоже остаётся без изменений.
UNCHANGED_IN_MEMORY_URLS = ["sqlite+aiosqlite:///file::memory:", *IN_MEMORY_URLS]


@pytest.fixture(autouse=True)
def clean_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Значения из окружения разработчика не должны влиять на проверки по умолчанию."""
    for name in ENV_VARS:
        monkeypatch.delenv(name, raising=False)


def make_settings(**overrides: Any) -> Settings:
    return load_settings(_env_file=None, **overrides)


def test_defaults() -> None:
    settings = make_settings()

    assert settings.app_env == "dev"
    assert settings.database_url == sqlite_url(API_DIR / "data" / "app.db")
    # CORS_ORIGINS не задан: в dev и test разрешён dev-сервер Vite по умолчанию.
    assert settings.cors_origins is None
    assert settings.effective_cors_origins == [DEFAULT_CORS_ORIGINS]
    assert settings.log_level == "INFO"
    # Секреты не заданы, опрос выключен, сроки — по умолчанию, заглушка входа выключена.
    assert settings.telegram_bot_token is None
    assert settings.telegram_bot_updates == "off"
    assert settings.telegram_login_request_ttl_seconds == DEFAULT_TELEGRAM_LOGIN_REQUEST_TTL_SECONDS
    assert settings.telegram_login_request_ttl_seconds == 300
    assert settings.jwt_secret is None
    assert settings.jwt_expires_seconds == DEFAULT_JWT_EXPIRES_SECONDS
    assert settings.jwt_expires_seconds == 604800
    assert settings.invite_expires_seconds == DEFAULT_INVITE_EXPIRES_SECONDS
    assert settings.invite_expires_seconds == 604800
    assert settings.dev_auth_enabled is False


def test_unset_jwt_secret_falls_back_to_development_key() -> None:
    """`None` у секрета — «переменная не задана»: вне `prod` токены подписываются
    фиксированным открытым ключом разработки, а не случайным значением процесса."""
    settings = make_settings()

    assert settings.effective_jwt_secret.get_secret_value() == DEV_JWT_SECRET
    # Открытый ключ не короче минимума HS256: PyJWT не предупреждает о нём.
    assert len(DEV_JWT_SECRET) >= MIN_JWT_SECRET_LENGTH


def test_set_jwt_secret_is_used_as_is() -> None:
    settings = make_settings(jwt_secret=TEST_JWT_SECRET)

    assert settings.effective_jwt_secret.get_secret_value() == TEST_JWT_SECRET


def test_defaults_do_not_depend_on_working_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`.env` и база по умолчанию отсчитываются от `apps/api`, а не от текущего каталога."""
    monkeypatch.chdir(tmp_path)

    settings = make_settings()

    assert Settings.model_config["env_file"] == API_DIR / ".env"
    assert settings.database_url == sqlite_url(API_DIR / "data" / "app.db")


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("sqlite+aiosqlite:///./data/app.db", sqlite_url(API_DIR / "data" / "app.db")),
        (
            "sqlite+aiosqlite:///data/nested/app.db",
            sqlite_url(API_DIR / "data" / "nested" / "app.db"),
        ),
        (
            "sqlite+aiosqlite:///file:data/app.db?mode=ro",
            f"sqlite+aiosqlite:///file:{API_DIR / 'data' / 'app.db'}?mode=ro",
        ),
    ],
)
def test_relative_sqlite_path_is_anchored_to_api_directory(url: str, expected: str) -> None:
    anchored = anchor_sqlite_path(url)

    # Движок разбирает адрес так же, как и исходный: путь и параметры сохраняются.
    assert make_url(anchored).database == make_url(expected).database
    assert dict(make_url(anchored).query) == dict(make_url(url).query)


@pytest.mark.parametrize(
    "url",
    [
        "sqlite+aiosqlite:////absolute/app.db",
        "sqlite+aiosqlite:///file:///absolute/app.db",
        "sqlite+aiosqlite:///file://localhost/absolute/app.db",
        "sqlite+aiosqlite:///:memory:",
        "sqlite+aiosqlite://",
        "postgresql+asyncpg://user:pass@localhost/db",
        "not a url",
    ],
)
def test_other_database_urls_are_left_unchanged(url: str) -> None:
    assert anchor_sqlite_path(url) == url


@pytest.mark.parametrize("url", UNCHANGED_IN_MEMORY_URLS, ids=UNCHANGED_IN_MEMORY_URLS)
def test_in_memory_urls_are_left_unchanged(url: str) -> None:
    """У базы в памяти нет пути: привязка к `apps/api` превратила бы её в файл
    (`file::memory:` становился файлом `…/apps/api/:memory:`)."""
    assert anchor_sqlite_path(url) == url
    assert make_settings(database_url=url).database_url == url


async def test_in_memory_url_stays_in_memory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Подключение по адресу `file::memory:` открывает базу в памяти, а не файл
    `…/apps/api/:memory:`. Для адресов с `mode=memory` достаточно предыдущей проверки:
    база в памяти и там, менялось только её имя."""
    monkeypatch.chdir(tmp_path)

    database = Database(make_settings(database_url=SHARED_MEMORY_URL).database_url)
    try:
        async with database.engine.connect() as connection:
            databases = (await connection.execute(text("PRAGMA database_list"))).all()
    finally:
        await database.dispose()

    # У базы в памяти `PRAGMA database_list` показывает пустой путь к файлу.
    assert databases == [(0, "main", "")]
    assert not (API_DIR / ":memory:").exists()
    assert not (API_DIR / "app.db").exists()


def test_environment_database_path_is_anchored_too(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:///./data/app.db")

    assert make_settings().database_url == sqlite_url(API_DIR / "data" / "app.db")


async def test_default_database_file_is_created_under_api_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Запуск приложения из «чужого» каталога создаёт базу под `apps/api` и ничего — рядом."""
    api_dir = tmp_path / "apps" / "api"
    other_dir = tmp_path / "elsewhere"
    other_dir.mkdir()
    monkeypatch.chdir(other_dir)
    monkeypatch.setattr(config, "API_DIR", api_dir)
    app = create_app(load_settings(_env_file=None, app_env="test", log_level="WARNING"))

    async with running(app), app_session(app) as session:
        assert (await session.execute(text("SELECT 1"))).scalar_one() == 1

    assert (api_dir / "data" / "app.db").is_file()
    assert list(other_dir.iterdir()) == []


@pytest.mark.parametrize(
    ("origin", "culprit"), INVALID_ORIGINS, ids=[o for o, _ in INVALID_ORIGINS]
)
def test_wildcard_or_malformed_origin_is_rejected(origin: str, culprit: str) -> None:
    """Ошибка запуска вместо «разрешить всем»: `*`, путь, чужая схема, `null`."""
    with pytest.raises(ValidationError) as error:
        make_settings(cors_origins=origin)

    message = str(error.value)
    assert "cors_origins" in message
    assert "CORS_ORIGINS" in message
    assert culprit in message


def test_origin_given_as_list_is_validated_too() -> None:
    with pytest.raises(ValidationError, match=r"\*"):
        make_settings(cors_origins=["https://app.example", "*"])


@pytest.mark.parametrize("origin", VALID_ORIGINS, ids=VALID_ORIGINS)
def test_valid_origin_is_accepted(origin: str) -> None:
    settings = make_settings(cors_origins=origin)

    assert settings.cors_origins == [origin]
    assert settings.effective_cors_origins == [origin]


@pytest.mark.parametrize(
    ("origin", "normalized"), NORMALIZED_ORIGINS, ids=[origin for origin, _ in NORMALIZED_ORIGINS]
)
def test_origin_scheme_and_host_are_lowercased(origin: str, normalized: str) -> None:
    """Браузер присылает источник с нижним регистром схемы и хоста, а middleware
    сравнивает строки: `http://LocalHost:5173` должен превратиться в `http://localhost:5173`."""
    settings = make_settings(cors_origins=origin)

    assert settings.cors_origins == [normalized]
    assert settings.effective_cors_origins == [normalized]


def test_environment_overrides_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:////tmp/other.db")
    monkeypatch.setenv("CORS_ORIGINS", "https://one.example, https://two.example")
    monkeypatch.setenv("LOG_LEVEL", "debug")

    settings = make_settings()

    assert settings.app_env == "prod"
    assert settings.database_url == "sqlite+aiosqlite:////tmp/other.db"
    assert settings.cors_origins == ["https://one.example", "https://two.example"]
    assert settings.log_level == "DEBUG"


def test_cors_origins_accepts_json_array(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", '["https://one.example", "https://two.example"]')

    assert make_settings().cors_origins == ["https://one.example", "https://two.example"]


def test_auth_variables_override_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", TEST_BOT_TOKEN)
    monkeypatch.setenv("TELEGRAM_BOT_UPDATES", "polling")
    monkeypatch.setenv("TELEGRAM_LOGIN_REQUEST_TTL_SECONDS", "60")
    monkeypatch.setenv("JWT_SECRET", TEST_JWT_SECRET)
    monkeypatch.setenv("JWT_EXPIRES_SECONDS", "3600")
    monkeypatch.setenv("INVITE_EXPIRES_SECONDS", "3600")
    monkeypatch.setenv("DEV_AUTH_ENABLED", "true")

    settings = make_settings()

    assert settings.telegram_bot_token is not None
    assert settings.telegram_bot_token.get_secret_value() == TEST_BOT_TOKEN
    assert settings.telegram_bot_updates == "polling"
    assert settings.telegram_login_request_ttl_seconds == 60
    assert settings.jwt_secret is not None
    assert settings.jwt_secret.get_secret_value() == TEST_JWT_SECRET
    assert settings.jwt_expires_seconds == 3600
    assert settings.invite_expires_seconds == 3600
    assert settings.dev_auth_enabled is True


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("JWT_EXPIRES_SECONDS", "0"),
        ("JWT_EXPIRES_SECONDS", "-1"),
        ("JWT_EXPIRES_SECONDS", "soon"),
        ("INVITE_EXPIRES_SECONDS", "0"),
        ("TELEGRAM_LOGIN_REQUEST_TTL_SECONDS", "0"),
        ("TELEGRAM_LOGIN_REQUEST_TTL_SECONDS", "-1"),
        ("TELEGRAM_LOGIN_REQUEST_TTL_SECONDS", "1.5"),
    ],
)
def test_out_of_range_duration_is_rejected_when_settings_are_created(
    name: str, value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ошибки создания настроек — только для диапазонов сроков (как у источников CORS)."""
    monkeypatch.setenv(name, value)

    with pytest.raises(ValidationError) as error:
        make_settings()

    assert name.lower() in str(error.value)


@pytest.mark.parametrize("value", ["webhook", "on", "POLLING", ""])
def test_unsuitable_updates_mode_is_rejected_when_settings_are_created(
    value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Способ получения сообщений бота — ровно `off` или `polling`: иное значение (в том
    числе пустое и в другом регистре) не загружается, и ошибка называет поле
    `telegram_bot_updates` — так же, как ошибки сроков называют свои переменные."""
    monkeypatch.setenv("TELEGRAM_BOT_UPDATES", value)

    with pytest.raises(ValidationError) as error:
        make_settings()

    assert "telegram_bot_updates" in str(error.value)


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("JWT_EXPIRES_SECONDS", "1"),
        ("INVITE_EXPIRES_SECONDS", "1"),
        ("TELEGRAM_LOGIN_REQUEST_TTL_SECONDS", "1"),
    ],
)
def test_boundary_durations_are_accepted(
    name: str, value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Границы диапазонов приняты: срок в 1 секунду — положительный."""
    monkeypatch.setenv(name, value)

    assert getattr(make_settings(), name.lower()) == int(value)


@pytest.mark.parametrize("app_env", ["dev", "test", "prod"])
def test_secrets_are_not_validated_when_settings_are_created(app_env: str) -> None:
    """Секреты проверяются только при запуске: текст `ValidationError` pydantic
    содержит `input_value=…`, то есть сам секрет, и попал бы в трейсбек неудачного запуска."""
    too_short = "s" * 20
    malformed = "no-colon-here-7f41"

    settings = make_settings(app_env=app_env, jwt_secret=too_short, telegram_bot_token=malformed)

    assert settings.jwt_secret is not None
    assert settings.jwt_secret.get_secret_value() == too_short
    assert settings.telegram_bot_token is not None
    assert settings.telegram_bot_token.get_secret_value() == malformed


def test_cors_origins_empty_value_disables_cors(monkeypatch: pytest.MonkeyPatch) -> None:
    """Пустое значение — «задано, но список пуст»: CORS выключен, а не значение по умолчанию."""
    monkeypatch.setenv("CORS_ORIGINS", "")

    settings = make_settings()

    assert settings.cors_origins == []
    assert settings.effective_cors_origins == []


@pytest.mark.parametrize("app_env", ["dev", "test"])
def test_unset_cors_origins_falls_back_to_dev_server_origin(app_env: str) -> None:
    settings = make_settings(app_env=app_env)

    assert settings.cors_origins is None
    assert settings.effective_cors_origins == [DEFAULT_CORS_ORIGINS]


async def test_prod_without_cors_origins_fails_startup() -> None:
    """`prod` без `CORS_ORIGINS`: приложение собирается, но сервис не запускается.

    Сборка отдельно от запуска: приложение собирают и без запуска (экспорт и проверка
    контракта), поэтому эта ошибка относится к запуску (lifespan), а не к сборке.
    """
    settings = make_settings(app_env="prod", database_url="sqlite+aiosqlite:///:memory:")

    app = create_app(settings)

    with pytest.raises(ValueError, match="CORS_ORIGINS") as error:
        async with running(app):
            pass
    # Проверка выполняется до остального старта: движок базы не создаётся.
    assert not hasattr(app.state, "database")
    # Без `CORS_ORIGINS` причина отказа — именно она, даже если секреты тоже не заданы.
    assert "JWT_SECRET" not in str(error.value)
    assert "TELEGRAM_BOT_TOKEN" not in str(error.value)


def settings_fit_for_prod(**overrides: Any) -> Settings:
    """Настройки, с которыми сервис в `prod` запускается: всё обязательное задано."""
    values: dict[str, Any] = {
        "app_env": "prod",
        "database_url": "sqlite+aiosqlite:///:memory:",
        "cors_origins": "https://app.example",
        "jwt_secret": secrets.token_hex(32),
        "telegram_bot_token": TEST_BOT_TOKEN,
        "telegram_bot_updates": "polling",
    }
    values.update(overrides)
    return make_settings(**values)


async def test_prod_starts_with_required_secrets() -> None:
    """С `CORS_ORIGINS`, `JWT_SECRET`, `TELEGRAM_BOT_TOKEN` и `TELEGRAM_BOT_UPDATES=polling`
    сервис в `prod` запускается — отказы в тестах ниже вызваны именно отсутствием или
    непригодностью переменной. Lifespan не ждёт Bot API: сессия бота подменена сценарной
    (автоматическая фикстура `offline_bot_api` в conftest.py), к настоящему Bot API тест
    не обращается."""
    app = create_app(settings_fit_for_prod())

    async with running(app), app_session(app) as session:
        assert (await session.execute(text("SELECT 1"))).scalar_one() == 1


async def test_prod_without_jwt_secret_fails_startup() -> None:
    """Сценарий «prod без секрета»: приложение собирается, но сервис не запускается."""
    app = create_app(settings_fit_for_prod(jwt_secret=None))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    assert "JWT_SECRET не задан" in str(error.value)
    # Проверка выполняется до остального старта: движок базы не создаётся.
    assert not hasattr(app.state, "database")


async def test_prod_with_short_jwt_secret_fails_startup() -> None:
    """Сценарий «prod с коротким секретом»: запуск прерывается с сообщением о минимальной длине."""
    too_short = "s" * (MIN_JWT_SECRET_LENGTH - 1)
    app = create_app(settings_fit_for_prod(jwt_secret=too_short))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    message = str(error.value)
    assert "JWT_SECRET" in message
    assert str(MIN_JWT_SECRET_LENGTH) in message
    assert too_short not in message
    assert not hasattr(app.state, "database")


async def test_prod_with_development_key_fails_startup() -> None:
    """Ключ разработки известен из исходников: в `prod` он непригоден, как и его отсутствие."""
    app = create_app(settings_fit_for_prod(jwt_secret=DEV_JWT_SECRET))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    assert "JWT_SECRET" in str(error.value)
    assert "разработки" in str(error.value)
    assert DEV_JWT_SECRET not in str(error.value)
    assert not hasattr(app.state, "database")


async def test_prod_with_public_test_key_fails_startup() -> None:
    """Ключ, которым тесты подписывают токены, опубликован в исходниках вместе с ключом
    разработки: в `prod` он непригоден так же — токен, подписанный им, может подделать
    каждый."""
    app = create_app(settings_fit_for_prod(jwt_secret=TEST_JWT_SECRET))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    assert "JWT_SECRET" in str(error.value)
    assert "тестов" in str(error.value)
    assert TEST_JWT_SECRET not in str(error.value)
    assert not hasattr(app.state, "database")


@pytest.mark.parametrize("app_env", ["dev", "test", "prod"])
@pytest.mark.parametrize(
    "secret",
    [
        " " * MIN_JWT_SECRET_LENGTH,
        "\t" * MIN_JWT_SECRET_LENGTH,
        f"{TEST_JWT_SECRET} ",
        f"\n{TEST_JWT_SECRET}",
        "a" * 40 + "  ",
    ],
    ids=["spaces", "tabs", "trailing-space", "leading-newline", "trailing-spaces"],
)
async def test_blank_or_untrimmed_jwt_secret_fails_startup_in_any_environment(
    app_env: str, secret: str
) -> None:
    """Ключ из одних пробелов или с пробелами по краям — почти наверняка ошибка конфигурации
    (случайные ключи пробелов не содержат), поэтому он отвергается в любом окружении:
    молча обрезать пробелы нельзя — ключом стал бы не тот, что задан."""
    app = create_app(settings_fit_for_prod(app_env=app_env, jwt_secret=secret))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    message = str(error.value)
    assert "JWT_SECRET" in message
    assert "пробел" in message
    if secret.strip():  # сам ключ в сообщении отсутствует
        assert secret.strip() not in message
    assert not hasattr(app.state, "database")


async def test_prod_without_bot_token_fails_startup() -> None:
    """Сценарий «prod без токена бота»: запуск прерывается, причина называет переменную."""
    app = create_app(settings_fit_for_prod(telegram_bot_updates="off", telegram_bot_token=None))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    assert "TELEGRAM_BOT_TOKEN не задан" in str(error.value)
    assert "TELEGRAM_BOT_UPDATES" not in str(error.value)
    assert not hasattr(app.state, "database")


async def test_prod_with_bot_token_without_polling_fails_startup() -> None:
    """Сценарий «prod без опроса»: с токеном бота и без `TELEGRAM_BOT_UPDATES=polling`
    сервис в `prod` не запускается — ссылки входа вели бы к боту, который не отвечает;
    причина называет переменную."""
    app = create_app(settings_fit_for_prod(telegram_bot_updates="off"))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    message = str(error.value)
    assert "TELEGRAM_BOT_UPDATES" in message
    assert "TELEGRAM_BOT_UPDATES=polling" in message
    assert not hasattr(app.state, "database")


@pytest.mark.parametrize("app_env", ["dev", "test", "prod"])
async def test_polling_without_bot_token_fails_startup_in_any_environment(app_env: str) -> None:
    """Сценарий «Опрос без токена бота»: с `TELEGRAM_BOT_UPDATES=polling` и без
    `TELEGRAM_BOT_TOKEN` сервис не запускается ни в каком окружении, и причина называет
    обе переменные — в `prod` раньше общей обязанности токена бота."""
    app = create_app(settings_fit_for_prod(app_env=app_env, telegram_bot_token=None))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    message = str(error.value)
    assert "TELEGRAM_BOT_UPDATES" in message
    assert "TELEGRAM_BOT_TOKEN не задан" in message
    assert not hasattr(app.state, "database")


@pytest.mark.parametrize("app_env", ["dev", "test"])
async def test_bot_token_without_jwt_secret_fails_startup_outside_prod(app_env: str) -> None:
    """Сценарий «Токен бота без ключа вне prod»: с токеном бота вход по Telegram настоящий,
    и без `JWT_SECRET` сервис не запускается ни в каком окружении — иначе (при `APP_ENV`
    по умолчанию `dev`) настоящий вход подписывался бы открытым ключом разработки."""
    app = create_app(settings_fit_for_prod(app_env=app_env, jwt_secret=None))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    message = str(error.value)
    assert "JWT_SECRET" in message
    assert "TELEGRAM_BOT_TOKEN" in message
    assert TEST_BOT_TOKEN not in message
    assert not hasattr(app.state, "database")


@pytest.mark.parametrize("app_env", ["dev", "test"])
async def test_dev_and_test_start_without_secrets(app_env: str) -> None:
    """Сценарий «dev без секрета»: без `JWT_SECRET` и токена бота сервис запускается
    (вход через Telegram при этом закрыт)."""
    app = create_app(make_settings(app_env=app_env, database_url="sqlite+aiosqlite:///:memory:"))

    async with running(app), app_session(app) as session:
        assert (await session.execute(text("SELECT 1"))).scalar_one() == 1


@pytest.mark.parametrize("app_env", ["dev", "test", "prod"])
async def test_short_jwt_secret_fails_startup_in_any_environment(app_env: str) -> None:
    """Слишком короткий ключ — ошибка и вне `prod`: работающий сервис никогда не подписывает
    токены коротким ключом."""
    too_short = "s" * 20
    app = create_app(settings_fit_for_prod(app_env=app_env, jwt_secret=too_short))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    assert "JWT_SECRET" in str(error.value)
    assert too_short not in str(error.value)
    assert not hasattr(app.state, "database")


@pytest.mark.parametrize(
    "malformed",
    ["no-colon-here-7f41", "1234567890:", ":AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw", "12 34:abc"],
)
@pytest.mark.parametrize("app_env", ["dev", "test", "prod"])
async def test_malformed_bot_token_fails_startup_in_any_environment(
    app_env: str, malformed: str
) -> None:
    """Токен бота не по формату `<число>:<непустая часть>` — ошибка запуска в любом окружении;
    сообщение называет переменную, но не содержит значения токена."""
    app = create_app(settings_fit_for_prod(app_env=app_env, telegram_bot_token=malformed))

    with pytest.raises(ValueError) as error:
        async with running(app):
            pass

    assert "TELEGRAM_BOT_TOKEN" in str(error.value)
    assert malformed not in str(error.value)
    assert not hasattr(app.state, "database")


@pytest.mark.parametrize("app_env", ["dev", "test"])
async def test_development_key_is_allowed_outside_prod(app_env: str) -> None:
    """Ключ разработки отвергается только в `prod`: вне его сервис с ним запускается."""
    app = create_app(settings_fit_for_prod(app_env=app_env, jwt_secret=DEV_JWT_SECRET))

    async with running(app):
        assert hasattr(app.state, "database")


def startup_warnings(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [
        record.getMessage()
        for record in caplog.records
        if record.name == "app.main" and record.levelno == logging.WARNING
    ]


@pytest.mark.parametrize("app_env", ["dev", "test"])
async def test_startup_without_jwt_secret_warns_once(
    app_env: str, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «dev без секрета» (предупреждение): без `JWT_SECRET` (и без токена бота —
    с ним сервис без секрета не запускается) о работе с открытым ключом разработки при
    старте пишется ровно одна строка WARNING с именем переменной. В `prod` без секрета
    сервис не запускается вовсе (см. `test_prod_without_jwt_secret_fails_startup`)."""
    app = create_app(
        settings_fit_for_prod(
            app_env=app_env, jwt_secret=None, telegram_bot_token=None, telegram_bot_updates="off"
        )
    )

    with caplog.at_level(logging.WARNING, logger="app.main"):
        async with running(app):
            pass

    warnings = startup_warnings(caplog)
    assert len(warnings) == 1
    assert "JWT_SECRET" in warnings[0]
    assert DEV_JWT_SECRET not in warnings[0]


@pytest.mark.parametrize("app_env", ["dev", "test", "prod"])
async def test_startup_with_jwt_secret_does_not_warn(
    app_env: str, caplog: pytest.LogCaptureFixture
) -> None:
    """Сценарий «Секрет задан»: предупреждения о незаданном `JWT_SECRET` нет."""
    secret = secrets.token_hex(32)
    app = create_app(settings_fit_for_prod(app_env=app_env, jwt_secret=secret))

    with caplog.at_level(logging.WARNING, logger="app.main"):
        async with running(app):
            pass

    assert not [message for message in startup_warnings(caplog) if "JWT_SECRET" in message]


def test_secrets_are_masked_in_text_representations_of_settings() -> None:
    """Сценарий «Настройки выводятся маской»."""
    settings = make_settings(telegram_bot_token=TEST_BOT_TOKEN, jwt_secret=TEST_JWT_SECRET)

    for representation in (repr(settings), str(settings), settings.model_dump_json()):
        assert TEST_BOT_TOKEN not in representation
        assert TEST_JWT_SECRET not in representation
    assert "**********" in repr(settings)
    assert "**********" in settings.model_dump_json()


def test_env_example_is_a_working_development_configuration() -> None:
    """`cp .env.example .env` даёт конфигурацию, с которой сервис в `dev` запускается:
    необязательные секреты в образце закомментированы, а не заданы пустым значением
    (пустой секрет — задан и непригоден — ошибка запуска)."""
    settings = load_settings(_env_file=API_DIR / ".env.example")

    settings.validate_for_startup()
    assert settings.app_env == "dev"
    assert settings.jwt_secret is None
    assert settings.telegram_bot_token is None
    assert settings.telegram_bot_updates == "off"
    assert settings.telegram_login_request_ttl_seconds == 300
    assert settings.dev_auth_enabled is False


def test_tooling_settings_are_the_settings_of_an_empty_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Команды контракта собирают приложение с теми же настройками, что у сервиса
    в пустом окружении, — что бы ни было в переменных окружения и в `.env`."""
    empty_environment = make_settings()
    env_file = tmp_path / ".env"
    env_file.write_text(
        "APP_ENV=prod\nDATABASE_URL=sqlite+aiosqlite:///:memory:\n"
        "CORS_ORIGINS=https://app.example\nLOG_LEVEL=DEBUG\n"
        "TELEGRAM_BOT_TOKEN=1234567890:from-env-file\n"
        "TELEGRAM_BOT_UPDATES=polling\n"
        "TELEGRAM_LOGIN_REQUEST_TTL_SECONDS=1\nJWT_SECRET=from-env-file\n"
        "JWT_EXPIRES_SECONDS=1\nINVITE_EXPIRES_SECONDS=1\nDEV_AUTH_ENABLED=true\n",
        encoding="utf-8",
    )
    monkeypatch.setitem(Settings.model_config, "env_file", env_file)
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
    monkeypatch.setenv("LOG_LEVEL", "DEBUG")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "1234567890:from-environment")
    monkeypatch.setenv("TELEGRAM_BOT_UPDATES", "polling")
    monkeypatch.setenv("TELEGRAM_LOGIN_REQUEST_TTL_SECONDS", "2")
    monkeypatch.setenv("JWT_SECRET", "from-environment")
    monkeypatch.setenv("JWT_EXPIRES_SECONDS", "2")
    monkeypatch.setenv("INVITE_EXPIRES_SECONDS", "2")
    monkeypatch.setenv("DEV_AUTH_ENABLED", "true")

    settings = tooling_settings()

    assert settings == empty_environment
    assert settings.app_env == "dev"
    assert settings.effective_cors_origins == [DEFAULT_CORS_ORIGINS]
    assert settings.log_level == "INFO"
    assert settings.telegram_bot_token is None
    assert settings.jwt_secret is None
    assert settings.dev_auth_enabled is False
    assert settings.telegram_bot_updates == "off"
    assert settings.telegram_login_request_ttl_seconds == DEFAULT_TELEGRAM_LOGIN_REQUEST_TTL_SECONDS
    assert settings.jwt_expires_seconds == DEFAULT_JWT_EXPIRES_SECONDS
    assert settings.invite_expires_seconds == DEFAULT_INVITE_EXPIRES_SECONDS
    # Каждое поле задано явно: у переменных окружения нет шанса на него повлиять.
    assert set(settings.model_fields_set) == set(Settings.model_fields)


def test_prod_accepts_explicit_origins() -> None:
    settings = make_settings(
        app_env="prod", cors_origins="https://app.example, https://app.example:8443"
    )

    assert settings.effective_cors_origins == ["https://app.example", "https://app.example:8443"]
    # Запуск с такими настройками не вызывает ошибок.
    create_app(settings)


def test_prod_accepts_explicitly_empty_origins() -> None:
    """Пустой список в prod — осознанное выключение CORS (например, общий источник за прокси)."""
    settings = make_settings(app_env="prod", cors_origins="")

    assert settings.effective_cors_origins == []
    create_app(settings)


def test_invalid_app_env_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "staging")

    with pytest.raises(ValidationError):
        make_settings()


def test_invalid_log_level_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOG_LEVEL", "VERBOSE")

    with pytest.raises(ValidationError):
        make_settings()


def test_init_arguments_win_over_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "prod")

    assert make_settings(app_env="test").app_env == "test"


def test_env_file_is_read_and_environment_wins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        "APP_ENV=test\nDATABASE_URL=sqlite+aiosqlite:///./from-env-file.db\nUNKNOWN=1\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:///./from-environment.db")

    settings = load_settings(_env_file=env_file)

    assert settings.app_env == "test"
    # Переменная окружения важнее; относительный путь в ней тоже отсчитывается от apps/api.
    assert settings.database_url == sqlite_url(API_DIR / "from-environment.db")
