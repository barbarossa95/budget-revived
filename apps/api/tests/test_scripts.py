"""Тесты корневых скриптов pnpm: единая проверка покрывает контракт и не трогает `uv.lock`."""

import json
from collections.abc import Mapping

import pytest

from tests.helpers import REPO_DIR

PACKAGE_JSON = REPO_DIR / "package.json"
API_SCRIPTS = ["dev:api", "test", "lint", "typecheck", "openapi:export", "openapi:check"]
LOCKED_UV_RUN = "uv run --locked --directory apps/api "


@pytest.fixture(scope="module")
def scripts() -> Mapping[str, str]:
    return json.loads(PACKAGE_JSON.read_text(encoding="utf-8"))["scripts"]


def test_check_script_runs_the_contract_check_alongside_other_checks(
    scripts: Mapping[str, str],
) -> None:
    """Сценарий «Устаревший контракт ломает общую проверку»: `pnpm check` — это цепочка
    `&&`, в которой есть `openapi:check`, поэтому неактуальный контракт даёт код ошибки."""
    steps = [step.strip() for step in scripts["check"].split("&&")]

    assert "pnpm openapi:check" in steps
    assert {"pnpm lint", "pnpm typecheck", "pnpm test"} <= set(steps)
    for step in steps:
        assert step.removeprefix("pnpm ") in scripts


@pytest.mark.parametrize("script", API_SCRIPTS)
def test_api_scripts_run_uv_locked(script: str, scripts: Mapping[str, str]) -> None:
    """Каждый запуск uv — с `--locked`: проверка не может молча переписать `uv.lock`."""
    for command in scripts[script].split("&&"):
        assert command.strip().startswith(LOCKED_UV_RUN)
