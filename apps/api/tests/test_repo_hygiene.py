"""Тесты правил игнорирования git: данные, секреты и артефакты не попадают в репозиторий."""

import shutil
import subprocess

import pytest

from tests.helpers import REPO_DIR

# Процесс запускается по абсолютному пути (правило S607): короткое имя не допускается.
GIT = shutil.which("git")

# База и её журналы, локальное окружение, окружение Python и зависимости Node.
IGNORED_PATHS = [
    "data/app.db",  # каталог, который мог создать запуск из корня репозитория
    "apps/api/data/app.db",
    "apps/api/data/x.db-wal",
    "apps/api/.env",
    "apps/api/.venv/bin/python",
    "node_modules/x",
    ".env.production",
]
# Образец настроек и исходный код (в том числе каталог `data` внутри исходников).
NOT_IGNORED_PATHS = [".env.example", "apps/web/src/data/x.ts"]


def is_ignored(path: str) -> bool:
    """Правила репозитория говорят, игнорируется ли путь: сами файлы создавать не нужно."""
    assert GIT is not None, "git не найден в PATH"
    result = subprocess.run(
        [GIT, "check-ignore", "--no-index", "--quiet", path],
        cwd=REPO_DIR,
        capture_output=True,
        text=True,
        check=False,
    )
    # 0 — путь игнорируется, 1 — нет; остальное — ошибка самого git.
    assert result.returncode in (0, 1), result.stderr
    return result.returncode == 0


@pytest.mark.parametrize("path", IGNORED_PATHS)
def test_data_secrets_and_artifacts_are_ignored(path: str) -> None:
    assert is_ignored(path), f"{path} должен игнорироваться"


@pytest.mark.parametrize("path", NOT_IGNORED_PATHS)
def test_examples_and_sources_are_not_ignored(path: str) -> None:
    assert not is_ignored(path), f"{path} не должен игнорироваться"
