"""Точки входа консольных команд; объявлены в `pyproject.toml` (`[project.scripts]`)."""

import sys

import uvicorn

from app.core import openapi
from app.core.config import API_DIR, Settings, tooling_settings
from app.main import create_app

EXPORT_HINT = "Выполните `pnpm openapi:export` и зафиксируйте обновлённый файл."

DEV_HOST = "127.0.0.1"
DEV_PORT = 8000
# Следим только за кодом приложения: иначе uvicorn опрашивает и `.venv`. Путь
# абсолютный, чтобы сервер разработки работал из любого каталога репозитория.
DEV_RELOAD_DIRS = [str(API_DIR / "app")]


def dev() -> None:
    """`api-dev`: сервер разработки с автоперезагрузкой на http://localhost:8000."""
    uvicorn.run(
        "app.main:app",
        host=DEV_HOST,
        port=DEV_PORT,
        reload=True,
        reload_dirs=DEV_RELOAD_DIRS,
        log_level=Settings().log_level.lower(),
    )


def export_openapi() -> int:
    """`api-export-openapi`: записывает контракт API в `apps/api/openapi.json`."""
    path = openapi.OPENAPI_FILE
    openapi.export_openapi(create_app(tooling_settings()), path)
    print(f"Контракт API записан в {path}")
    return 0


def check_openapi() -> int:
    """`api-check-openapi`: 0, если файл контракта совпадает со спецификацией из кода, иначе 1."""
    result = openapi.check_openapi(create_app(tooling_settings()), openapi.OPENAPI_FILE)
    if result.is_up_to_date:
        print("Контракт API актуален.")
        return 0

    print(
        f"Контракт API устарел: {result.path} отличается от спецификации из кода.", file=sys.stderr
    )
    if result.report:
        print(result.report, file=sys.stderr)
    print(EXPORT_HINT, file=sys.stderr)
    return 1
