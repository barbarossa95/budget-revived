"""Настройки приложения из переменных окружения и локального файла `.env`."""

import json
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import parse_qsl

from pydantic import BeforeValidator, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

AppEnv = Literal["dev", "test", "prod"]
LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]

# Каталог `apps/api`. Файл `.env`, база данных по умолчанию и относительные пути
# в `DATABASE_URL` отсчитываются от него, а не от текущего каталога процесса:
# команды одинаково работают и из корня репозитория, и из `apps/api`.
API_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = API_DIR / ".env"

DEFAULT_DATABASE_URL = "sqlite+aiosqlite:///./data/app.db"
DEFAULT_CORS_ORIGINS = "http://localhost:5173"

# Допустимый источник CORS: схема, хост и необязательный порт — без пути, параметров,
# подстановочных знаков и `null`. Схема и хост регистронезависимы: флаг `re.IGNORECASE`
# нужен только схеме (хост и так допускает оба регистра).
ORIGIN_PATTERN = re.compile(r"https?://[A-Za-z0-9.\-\[\]:]+(:[0-9]+)?", re.ASCII | re.IGNORECASE)

DEFAULT_JWT_EXPIRES_SECONDS = 7 * 24 * 60 * 60
# Пять минут: столько действует запрос на вход через Telegram с момента создания — за это
# время пользователь успевает нажать «Начать» в боте, а ссылка входа не живёт дольше нужного.
DEFAULT_TELEGRAM_LOGIN_REQUEST_TTL_SECONDS = 300
# Семь суток: приглашение к счёту действует неделю, если срок не задан в настройках.
DEFAULT_INVITE_EXPIRES_SECONDS = 7 * 24 * 60 * 60

# Минимальная длина ключа HS256 — как в RFC 7518 (не меньше размера хеша): PyJWT
# предупреждает о более коротких ключах при каждой подписи и проверке.
MIN_JWT_SECRET_LENGTH = 32

# Открытый ключ разработки: известен из исходников и пригоден только для локального
# запуска. Им подписываются токены, когда `JWT_SECRET` не задан — там, где это разрешено
# (без токена бота и вне `prod`), а о работе с этим ключом при старте пишется предупреждение.
DEV_JWT_SECRET = "dev-only-insecure-jwt-key-budgen-revived-0001"  # noqa: S105 — фиктивный ключ, не секрет
# Ключ, которым тесты подписывают и проверяют токены. Как и ключ разработки, известен
# из исходников, поэтому для `prod` непригоден так же.
TEST_JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789abcdef"  # noqa: S105 — фиктивный ключ, не секрет
# Ключи, опубликованные в исходниках: токен, подписанный любым из них, может подделать
# каждый, поэтому в `prod` они равносильны отсутствию ключа.
PUBLIC_JWT_SECRETS = (DEV_JWT_SECRET, TEST_JWT_SECRET)

# Токен бота Telegram: `<число>:<непустая часть>`. Формат проверяется при старте, а не
# валидатором поля: текст `ValidationError` pydantic содержит `input_value=…`, то есть
# сам токен, и попал бы в трейсбек неудачного запуска.
BOT_TOKEN_PATTERN = re.compile(r"[0-9]+:.+")


def _parse_origins(value: object) -> object:
    """Принимает JSON-массив либо список источников через запятую."""
    if not isinstance(value, str):
        return value
    value = value.strip()
    if not value:
        return []
    if value.startswith("["):
        return json.loads(value)
    return [origin.strip() for origin in value.split(",") if origin.strip()]


def _normalize_log_level(value: object) -> object:
    """Приводит имя уровня к верхнему регистру: `info` и `INFO` равнозначны."""
    return value.strip().upper() if isinstance(value, str) else value


def _normalize_origin(origin: str) -> str:
    """Схему и хост приводит к нижнему регистру: так источник присылает браузер.

    Middleware CORS сравнивает источник из запроса со строкой из списка, поэтому
    `http://LocalHost:5173` без нормализации никогда бы не совпал с `Origin`.
    Порт состоит только из цифр и от регистра не зависит.
    """
    return origin.lower()


def is_memory_database(database: str, query: Mapping[str, str | tuple[str, ...]]) -> bool:
    """`True` для базы SQLite в памяти: `:memory:`, `file::memory:` или `file:` с `mode=memory`."""
    if not database.startswith("file:"):
        return database == ":memory:"
    path, _, embedded_query = database[5:].partition("?")
    parameters = (*parse_qsl(embedded_query), *query.items())
    return path == ":memory:" or ("mode", "memory") in parameters


def anchor_sqlite_path(url: str) -> str:
    """Относительный путь файла SQLite отсчитывает от `apps/api`, а не от текущего каталога.

    Абсолютные пути, адреса базы в памяти (`:memory:`, `file::memory:…`, `…?mode=memory`),
    пустой адрес и адреса других СУБД не меняются. Адрес, который не удалось разобрать,
    тоже: ошибка в нём покажется при создании движка.
    """
    try:
        parsed = make_url(url)
    except ArgumentError:
        return url
    database = parsed.database
    if (
        parsed.get_backend_name() != "sqlite"
        or not database
        or is_memory_database(database, parsed.query)
    ):
        return url
    # Адрес вида `file:путь?параметры` SQLite тоже разбирает относительно текущего каталога.
    prefix, location = ("file:", database[5:]) if database.startswith("file:") else ("", database)
    path, separator, query = location.partition("?")
    if not path or Path(path).is_absolute():
        return url
    anchored = f"{prefix}{API_DIR / path}{separator}{query}"
    # Адрес пересобирает сам SQLAlchemy (`render_as_string` — обратное преобразование
    # к `make_url`): движок снова разберёт его и получит тот же путь и те же параметры.
    return parsed.set(database=anchored).render_as_string(hide_password=False)


class Settings(BaseSettings):
    """Настройки приложения; переменные окружения имеют приоритет над `.env`."""

    model_config = SettingsConfigDict(env_file=ENV_FILE, env_file_encoding="utf-8", extra="ignore")

    app_env: AppEnv = "dev"
    database_url: str = DEFAULT_DATABASE_URL
    # `None` — переменная не задана (см. `effective_cors_origins`); `[]` — CORS выключен.
    cors_origins: Annotated[list[str] | None, NoDecode, BeforeValidator(_parse_origins)] = None
    log_level: Annotated[LogLevel, BeforeValidator(_normalize_log_level)] = "INFO"
    # Секреты: `None` — переменная не задана (вне `prod` это допустимо). Секрет
    # покидает `SecretStr` только там, где им пользуются; в `repr`, `str` и JSON
    # настроек остаётся маска.
    telegram_bot_token: SecretStr | None = None
    jwt_secret: SecretStr | None = None
    jwt_expires_seconds: int = Field(default=DEFAULT_JWT_EXPIRES_SECONDS, gt=0)
    # Срок действия приглашения к счёту (`INVITE_EXPIRES_SECONDS`). Секретом не является.
    invite_expires_seconds: int = Field(default=DEFAULT_INVITE_EXPIRES_SECONDS, gt=0)
    # Как сервис получает сообщения бота (`/start <токен>` для входа): `off` — не получает
    # вообще (тесты, команды контракта; вход через Telegram отвечает 503), `polling` — долгим
    # опросом Bot API в lifespan приложения, одним процессом на токен бота.
    telegram_bot_updates: Literal["off", "polling"] = "off"
    # Срок действия запроса на вход через Telegram (`TELEGRAM_LOGIN_REQUEST_TTL_SECONDS`).
    telegram_login_request_ttl_seconds: int = Field(
        default=DEFAULT_TELEGRAM_LOGIN_REQUEST_TTL_SECONDS, gt=0
    )
    dev_auth_enabled: bool = False

    @field_validator("database_url")
    @classmethod
    def _anchor_relative_sqlite_path(cls, url: str) -> str:
        return anchor_sqlite_path(url)

    @field_validator("cors_origins")
    @classmethod
    def _validate_origins(cls, origins: list[str] | None) -> list[str] | None:
        """Источник с путём, `*` или без схемы — ошибка запуска, а не «разрешить всем».

        Прошедшие проверку источники нормализуются: схема и хост — в нижнем регистре,
        как в заголовке `Origin`, с которым их сравнивает middleware.
        """
        invalid = [origin for origin in origins or [] if not ORIGIN_PATTERN.fullmatch(origin)]
        if invalid:
            raise ValueError(
                f"CORS_ORIGINS: недопустимый источник {', '.join(repr(o) for o in invalid)}. "
                f"Укажите схему и хост с необязательным портом (например {DEFAULT_CORS_ORIGINS}) "
                "без пути, параметров и подстановочных знаков."
            )
        return [_normalize_origin(origin) for origin in origins] if origins is not None else None

    @property
    def effective_cors_origins(self) -> list[str]:
        """Источники CORS, с которыми настраивается middleware.

        Если `CORS_ORIGINS` не задан: в `dev` и `test` разрешён dev-сервер Vite по
        умолчанию, в `prod` — пустой список: с такой настройкой сервис не запускается
        (проверяет `validate_for_startup`), а до запуска CORS закрыт.
        Явный пустой список CORS выключает (запросы из других источников не разрешаются).
        """
        if self.cors_origins is not None:
            return self.cors_origins
        if self.app_env == "prod":
            return []
        return [DEFAULT_CORS_ORIGINS]

    @property
    def effective_jwt_secret(self) -> SecretStr:
        """Ключ, которым подписываются и проверяются токены доступа.

        Заданный `JWT_SECRET`, а если он не задан — открытый ключ разработки
        (`DEV_JWT_SECRET`). Без секрета сервис запускается только там, где входом по
        Telegram никто не пользуется (нет токена бота, не `prod`), и о работе с ключом
        разработки при старте пишется предупреждение.
        Значение вычисляется из поля, а не генерируется: все запросы одного процесса
        подписывают и проверяют токены одним ключом.
        """
        if self.jwt_secret is not None:
            return self.jwt_secret
        return SecretStr(DEV_JWT_SECRET)

    def validate_for_startup(self) -> None:
        """Проверяет конфигурацию, без которой сервис не запускается.

        Вызывается при старте приложения (lifespan), а не при его сборке: приложение
        собирают и без запуска — экспорт и проверка контракта — и эти команды не
        должны зависеть от того, что задано в окружении. Сообщения называют
        переменную и подсказывают, что задать, но никогда не содержат значений.
        """
        if self.cors_origins is None and self.app_env == "prod":
            raise ValueError(
                "CORS_ORIGINS не задан: в prod перечислите разрешённые источники явно, "
                "например CORS_ORIGINS=https://app.example (или оставьте список пустым, "
                "чтобы выключить CORS)."
            )
        jwt_secret = self.jwt_secret.get_secret_value() if self.jwt_secret is not None else None
        if jwt_secret is None and self.app_env == "prod":
            raise ValueError(
                "JWT_SECRET не задан: в prod задайте случайный ключ подписи токенов "
                f"не короче {MIN_JWT_SECRET_LENGTH} символов (например, openssl rand -hex 32)."
            )
        if jwt_secret is None and self.telegram_bot_token is not None:
            # `APP_ENV` по умолчанию `dev`: задать один токен бота — и настоящий вход
            # по Telegram подписывался бы открытым ключом разработки.
            raise ValueError(
                "JWT_SECRET не задан, а TELEGRAM_BOT_TOKEN задан: с токеном бота вход по "
                "Telegram настоящий, и его токены нельзя подписывать открытым ключом "
                "разработки. Задайте JWT_SECRET (например, openssl rand -hex 32) в любом "
                "окружении, где задан TELEGRAM_BOT_TOKEN."
            )
        if jwt_secret is not None and jwt_secret != jwt_secret.strip():
            raise ValueError(
                "JWT_SECRET состоит только из пробелов или задан с пробелами по краям: "
                "укажите ключ без пробелов по краям (например, openssl rand -hex 32)."
            )
        if jwt_secret is not None and len(jwt_secret) < MIN_JWT_SECRET_LENGTH:
            raise ValueError(
                "JWT_SECRET слишком короткий: ключ подписи токенов должен быть "
                f"не короче {MIN_JWT_SECRET_LENGTH} символов (например, openssl rand -hex 32)."
            )
        # `strip()` — на случай, если порядок проверок изменится: сравнивается само значение ключа.
        if (
            jwt_secret is not None
            and self.app_env == "prod"
            and jwt_secret.strip() in PUBLIC_JWT_SECRETS
        ):
            raise ValueError(
                "JWT_SECRET совпадает с открытым ключом разработки или тестов: в prod "
                "задайте собственный случайный ключ (например, openssl rand -hex 32)."
            )
        bot_token = (
            self.telegram_bot_token.get_secret_value()
            if self.telegram_bot_token is not None
            else None
        )
        # Опрос сообщений и токен бота имеют смысл только вместе: без опроса бот не отвечает
        # на ссылки входа, без токена опросу не к чему подключаться.
        polling = self.telegram_bot_updates == "polling"
        if polling and bot_token is None:
            # Проверка раньше общей обязанности токена в `prod`: причина называет обе
            # переменные — включённый опрос без бота это ошибка конфигурации.
            raise ValueError(
                "TELEGRAM_BOT_UPDATES=polling, а TELEGRAM_BOT_TOKEN не задан: опрос сообщений "
                "бота невозможен без токена бота. Задайте TELEGRAM_BOT_TOKEN (токен от "
                "@BotFather) или выключите опрос (TELEGRAM_BOT_UPDATES=off)."
            )
        if bot_token is None and self.app_env == "prod":
            raise ValueError(
                "TELEGRAM_BOT_TOKEN не задан: в prod укажите токен бота, полученный у @BotFather."
            )
        if bot_token is not None and not BOT_TOKEN_PATTERN.fullmatch(bot_token):
            raise ValueError(
                "TELEGRAM_BOT_TOKEN имеет неверный формат: ожидается <число>:<непустая часть> — "
                "скопируйте токен бота у @BotFather целиком."
            )
        if not polling and bot_token is not None and self.app_env == "prod":
            # В prod вход через Telegram — единственный вход: ссылки, по которым бот не
            # отвечает, не должны выдаваться.
            raise ValueError(
                "TELEGRAM_BOT_UPDATES не задан или равен off: в prod с токеном бота укажите "
                "TELEGRAM_BOT_UPDATES=polling — без опроса сообщений бот не подтверждает вход "
                "и ссылки входа ведут к боту, который не отвечает."
            )


def tooling_settings() -> Settings:
    """Настройки, с которыми консольные команды собирают приложение, не запуская его.

    Те же значения, что у приложения в пустом окружении, заданные явно: значения
    из переменных окружения и `.env` не влияют на результат (аргументы конструктора
    старше всех остальных источников). Команды контракта (экспорт и проверка) поэтому
    работают при любых настройках — в том числе при `prod` без `CORS_ORIGINS`,
    `JWT_SECRET` и `TELEGRAM_BOT_TOKEN`, с которыми сервис не запускается; сам
    контракт от настроек не зависит.
    """
    return Settings(
        app_env="dev",
        database_url=DEFAULT_DATABASE_URL,
        cors_origins=None,
        log_level="INFO",
        telegram_bot_token=None,
        telegram_bot_updates="off",
        telegram_login_request_ttl_seconds=DEFAULT_TELEGRAM_LOGIN_REQUEST_TTL_SECONDS,
        jwt_secret=None,
        jwt_expires_seconds=DEFAULT_JWT_EXPIRES_SECONDS,
        invite_expires_seconds=DEFAULT_INVITE_EXPIRES_SECONDS,
        dev_auth_enabled=False,
    )
