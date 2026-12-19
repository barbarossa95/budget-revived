"""Тесты запуска сервиса настоящим сервером.

`uvicorn app.main:app` запускается отдельным процессом — так же, как вручную:
с настройками, непригодными для работы, сервис отказывается служить, с явными —
запускается.
"""

import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx

from app.api.router import API_PREFIX
from tests.helpers import API_DIR, child_environment, sqlite_url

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


def test_server_refuses_to_start_in_prod_without_cors_origins(tmp_path: Path) -> None:
    """`APP_ENV=prod` без `CORS_ORIGINS`: сервер не начинает обслуживать запросы,
    называет причину и завершается с ненулевым кодом."""
    result = subprocess.run(
        server_command(free_port()),
        cwd=API_DIR,
        env=child_environment(
            APP_ENV="prod", DATABASE_URL=sqlite_url(tmp_path / "data" / "app.db")
        ),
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


def test_server_starts_in_prod_with_explicit_cors_origins(tmp_path: Path) -> None:
    """Тот же запуск с явными источниками: сервер поднимается и отвечает на проверку
    здоровья — отказ выше вызван именно отсутствием `CORS_ORIGINS`."""
    port = free_port()
    database_file = tmp_path / "data" / "app.db"
    server = subprocess.Popen(
        server_command(port),
        cwd=API_DIR,
        env=child_environment(
            APP_ENV="prod",
            CORS_ORIGINS="https://app.example",
            DATABASE_URL=sqlite_url(database_file),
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
    assert database_file.is_file()
