"""Тесты настроек приложения."""

from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.engine import make_url

from app.core import config
from app.core.config import API_DIR, DEFAULT_CORS_ORIGINS, Settings, anchor_sqlite_path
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
    ("HTTPS://app.example", "'HTTPS://app.example'"),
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


def test_prod_without_cors_origins_fails_startup() -> None:
    settings = make_settings(app_env="prod")

    with pytest.raises(ValueError, match="CORS_ORIGINS"):
        create_app(settings)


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
