"""Тесты запуска сервиса настоящим сервером.

`uvicorn app.main:app` запускается отдельным процессом — так же, как вручную:
с настройками, непригодными для работы, сервис отказывается служить, с явными —
запускается.
"""

import secrets
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

from app.api.router import API_PREFIX
from app.core.config import DEV_JWT_SECRET
from tests.helpers import API_DIR, TEST_BOT_TOKEN, TEST_JWT_SECRET, child_environment, sqlite_url

HOST = "127.0.0.1"
STARTUP_TIMEOUT_SECONDS = 30.0

# Настоящий `uvicorn app.main:app` в отдельном процессе. Локальный `.env` разработчика
# отключается, чтобы действовали только переменные окружения теста.
RUN_SERVER = """
import uvicorn

from app.core.config import Settings

Settings.model_config["env_file"] = None
uvicorn.run("app.main:app", host="127.0.0.1", port=__PORT__)
"""


def free_port() -> int:
    """Свободный на момент вызова порт: на 8000 может работать сервер разработчика."""
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return int(sock.getsockname()[1])


def server_command(port: int) -> list[str]:
    return [sys.executable, "-c", RUN_SERVER.replace("__PORT__", str(port))]


def server_environment(database_file: Path, **variables: str) -> dict[str, str]:
    """Окружение сервера в `prod` с временной базой; `.env` и лишние переменные не действуют."""
    return child_environment(APP_ENV="prod", DATABASE_URL=sqlite_url(database_file), **variables)


def wait_for_health(port: int, server: subprocess.Popen[str]) -> httpx.Response | None:
    """Первый ответ `GET /api/health`; `None`, если время вышло или процесс завершился."""
    url = f"http://{HOST}:{port}{API_PREFIX}/health"
    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline and server.poll() is None:
        try:
            return httpx.get(url, timeout=1.0)
        except httpx.TransportError:
            time.sleep(0.1)
    return None


def run_server_until_exit(
    database_file: Path, **variables: str
) -> subprocess.CompletedProcess[str]:
    """Запускает сервер `prod` и ждёт, пока он завершится сам: сервер, которому не хватает
    настроек, отказывает на старте сразу. Работающий сервер остановит таймаут — тест упадёт."""
    return subprocess.run(
        server_command(free_port()),
        cwd=API_DIR,
        env=server_environment(database_file, CORS_ORIGINS="https://app.example", **variables),
        capture_output=True,
        text=True,
        timeout=STARTUP_TIMEOUT_SECONDS,
        check=False,
    )


def test_server_refuses_to_start_in_prod_without_cors_origins(tmp_path: Path) -> None:
    """`APP_ENV=prod` без `CORS_ORIGINS`: сервер не начинает обслуживать запросы,
    называет причину и завершается с ненулевым кодом."""
    result = subprocess.run(
        server_command(free_port()),
        cwd=API_DIR,
        env=server_environment(tmp_path / "data" / "app.db"),
        capture_output=True,
        text=True,
        timeout=STARTUP_TIMEOUT_SECONDS,
        check=False,
    )

    assert result.returncode != 0
    assert "CORS_ORIGINS не задан" in result.stderr
    assert "Application startup failed" in result.stderr
    assert "Application startup complete" not in result.stderr
    assert "Uvicorn running on" not in result.stderr
    # Причина обнаружена до остального старта: база не создана.
    assert not (tmp_path / "data").exists()


def unfit_prod_auth_settings() -> dict[str, tuple[dict[str, str], str, str | None]]:
    """Настройки `prod`, с которыми сервер отказывается стартовать, — по одной на причину.

    Имя случая → (переменные сверх обязательных `CORS_ORIGINS`, фраза причины отказа,
    значение, которого не должно быть в выводе; `None` — переменная не задана).
    """
    jwt_secret = secrets.token_hex(32)
    too_short = "s" * 20
    malformed = "no-colon-here-7f41"
    return {
        "without-jwt-secret": ({}, "JWT_SECRET не задан", None),
        "short-jwt-secret": ({"JWT_SECRET": too_short}, "JWT_SECRET слишком короткий", too_short),
        "development-key": (
            {"JWT_SECRET": DEV_JWT_SECRET},
            "JWT_SECRET совпадает с открытым ключом разработки",
            DEV_JWT_SECRET,
        ),
        "test-key": (
            {"JWT_SECRET": TEST_JWT_SECRET},
            "JWT_SECRET совпадает с открытым ключом разработки или тестов",
            TEST_JWT_SECRET,
        ),
        "spaces-instead-of-secret": (
            {"JWT_SECRET": " " * 32},
            "JWT_SECRET состоит только из пробелов",
            None,
        ),
        "secret-with-trailing-space": (
            {"JWT_SECRET": f"{jwt_secret} "},
            "задан с пробелами по краям",
            jwt_secret,
        ),
        "without-bot-token": ({"JWT_SECRET": jwt_secret}, "TELEGRAM_BOT_TOKEN не задан", None),
        "without-bot-updates": (
            {"JWT_SECRET": jwt_secret, "TELEGRAM_BOT_TOKEN": TEST_BOT_TOKEN},
            "TELEGRAM_BOT_UPDATES не задан или равен off",
            None,
        ),
        "polling-without-bot-token": (
            {"JWT_SECRET": jwt_secret, "TELEGRAM_BOT_UPDATES": "polling"},
            "TELEGRAM_BOT_UPDATES=polling, а TELEGRAM_BOT_TOKEN не задан",
            None,
        ),
        "malformed-bot-token": (
            {"JWT_SECRET": jwt_secret, "TELEGRAM_BOT_TOKEN": malformed},
            "TELEGRAM_BOT_TOKEN имеет неверный формат",
            malformed,
        ),
    }


@pytest.mark.parametrize(
    ("variables", "reason", "hidden_value"),
    list(unfit_prod_auth_settings().values()),
    ids=list(unfit_prod_auth_settings()),
)
def test_server_refuses_to_start_in_prod_with_unfit_auth_settings(
    tmp_path: Path, variables: dict[str, str], reason: str, hidden_value: str | None
) -> None:
    """Сценарии «prod без секрета», «prod с коротким секретом», «prod с непригодным
    секретом», «prod без токена бота», «prod без опроса сообщений», «опрос без токена бота»
    и токен бота неверного формата: сервер называет переменную, не раскрывает значение
    и не начинает обслуживать запросы."""
    database_file = tmp_path / "data" / "app.db"

    result = run_server_until_exit(database_file, **variables)

    assert result.returncode != 0
    assert reason in result.stderr
    assert "Application startup failed" in result.stderr
    assert "Application startup complete" not in result.stderr
    assert "Uvicorn running on" not in result.stderr
    # Ни в журнале, ни в трейсбеке неудачного запуска нет значения секретов.
    output = result.stdout + result.stderr
    if hidden_value is not None:
        assert hidden_value not in output
    # Причина обнаружена до остального старта: база не создана.
    assert not database_file.parent.exists()


def test_server_refuses_to_start_with_bot_token_but_without_jwt_secret_outside_prod(
    tmp_path: Path,
) -> None:
    """Сценарий «Токен бота без ключа вне prod»: `APP_ENV=dev` (умолчание) и `TELEGRAM_BOT_TOKEN`
    без `JWT_SECRET` — настоящий вход по Telegram нельзя подписывать открытым ключом
    разработки, поэтому сервер называет обе переменные и не начинает обслуживать запросы."""
    database_file = tmp_path / "data" / "app.db"
    result = subprocess.run(
        server_command(free_port()),
        cwd=API_DIR,
        env=child_environment(
            APP_ENV="dev", DATABASE_URL=sqlite_url(database_file), TELEGRAM_BOT_TOKEN=TEST_BOT_TOKEN
        ),
        capture_output=True,
        text=True,
        timeout=STARTUP_TIMEOUT_SECONDS,
        check=False,
    )

    assert result.returncode != 0
    assert "JWT_SECRET" in result.stderr
    assert "TELEGRAM_BOT_TOKEN" in result.stderr
    assert "Application startup failed" in result.stderr
    assert "Application startup complete" not in result.stderr
    assert "Uvicorn running on" not in result.stderr
    assert TEST_BOT_TOKEN not in result.stdout + result.stderr
    # Причина обнаружена до остального старта: база не создана.
    assert not database_file.parent.exists()


def test_server_starts_in_prod_with_explicit_cors_origins(tmp_path: Path) -> None:
    """Тот же запуск с явными источниками: сервер поднимается и отвечает на проверку
    здоровья — отказ выше вызван именно отсутствием `CORS_ORIGINS`."""
    port = free_port()
    database_file = tmp_path / "data" / "app.db"
    server = subprocess.Popen(
        server_command(port),
        cwd=API_DIR,
        env=server_environment(
            database_file,
            CORS_ORIGINS="https://app.example",
            JWT_SECRET=secrets.token_hex(32),
            TELEGRAM_BOT_TOKEN=TEST_BOT_TOKEN,
            TELEGRAM_BOT_UPDATES="polling",
        ),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        response = wait_for_health(port, server)
    finally:
        server.terminate()
        stderr = server.communicate(timeout=STARTUP_TIMEOUT_SECONDS)[1]

    assert response is not None and response.status_code == 200, stderr
    assert "Application startup complete" in stderr
    # Опрос включён, но готовность сервиса от Bot API не зависит: сервер отвечает, даже если
    # Bot API недоступен или отклонил фиктивный токен.
    assert database_file.is_file()
