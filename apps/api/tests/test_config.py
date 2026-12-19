"""Тесты настроек приложения."""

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
    Settings,
    anchor_sqlite_path,
    tooling_settings,
)
from app.core.db import Database
from app.main import create_app
from tests.helpers import app_session, load_settings, running, sqlite_url

ENV_VARS = ("APP_ENV", "DATABASE_URL", "CORS_ORIGINS", "LOG_LEVEL")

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

    with pytest.raises(ValueError, match="CORS_ORIGINS"):
        async with running(app):
            pass
    # Проверка выполняется до остального старта: движок базы не создаётся.
    assert not hasattr(app.state, "database")


def test_tooling_settings_are_the_settings_of_an_empty_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Команды контракта собирают приложение с теми же настройками, что у сервиса
    в пустом окружении, — что бы ни было в переменных окружения и в `.env`."""
    empty_environment = make_settings()
    env_file = tmp_path / ".env"
    env_file.write_text(
        "APP_ENV=prod\nDATABASE_URL=sqlite+aiosqlite:///:memory:\n"
        "CORS_ORIGINS=https://app.example\nLOG_LEVEL=DEBUG\n",
        encoding="utf-8",
    )
    monkeypatch.setitem(Settings.model_config, "env_file", env_file)
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
    monkeypatch.setenv("LOG_LEVEL", "DEBUG")

    settings = tooling_settings()

    assert settings == empty_environment
    assert settings.app_env == "dev"
    assert settings.effective_cors_origins == [DEFAULT_CORS_ORIGINS]
    assert settings.log_level == "INFO"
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
