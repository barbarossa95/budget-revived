"""Всё, что связано с OpenAPI-спецификацией: `operationId`, сериализация, экспорт и проверка."""

import difflib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from fastapi import FastAPI

from app.api.router import API_PREFIX

# Контракт хранится рядом с производителем: apps/api/openapi.json.
OPENAPI_FILE = Path(__file__).resolve().parents[2] / "openapi.json"

_WORD_SEPARATORS = re.compile(r"[_\-]+")


class _Route(Protocol):
    """Часть описания маршрута, по которой строится `operationId`.

    FastAPI передаёт сюда как «настоящие» `APIRoute`, так и свои внутренние описания
    включённых маршрутов, поэтому важны только атрибуты, а не конкретный класс.
    """

    @property
    def path_format(self) -> str: ...

    @property
    def methods(self) -> set[str] | None: ...

    @property
    def operation_id(self) -> str | None: ...


def _capitalize(part: str) -> str:
    """`account_id` и `account-id` → `AccountId`."""
    words = _WORD_SEPARATORS.split(part)
    return "".join(word[:1].upper() + word[1:] for word in words if word)


def generate_operation_id(route: _Route) -> str:
    """Строит `operationId` только из метода и пути маршрута.

    `GET /api/health` → `getHealth`, `GET /api/accounts/{account_id}` →
    `getAccountsByAccountId`. Префикс API не входит в идентификатор, поэтому
    добавление других маршрутов или смена префикса не меняет существующие имена.
    """
    if route.operation_id is not None:
        return route.operation_id
    if not route.methods or len(route.methods) != 1:
        raise ValueError(
            f"Маршрут {route.path_format} обрабатывает несколько методов; "
            "укажите для него operation_id явно."
        )

    path = route.path_format
    if path.startswith(f"{API_PREFIX}/"):
        path = path.removeprefix(API_PREFIX)

    parts = [next(iter(route.methods)).lower()]
    for segment in path.split("/"):
        if not segment:
            continue
        if segment.startswith("{") and segment.endswith("}"):
            parts.append("By")
            segment = segment[1:-1]
        parts.append(_capitalize(segment))
    return "".join(parts)


def operation_ids(schema: dict[str, Any]) -> list[str]:
    """Все `operationId` спецификации в порядке следования путей."""
    return [
        operation["operationId"]
        for path_item in schema["paths"].values()
        for operation in path_item.values()
        if isinstance(operation, dict) and "operationId" in operation
    ]


def serialize_openapi(app: FastAPI) -> str:
    """Детерминированный текст спецификации: одинаковый код даёт побайтно одинаковый файл.

    Сортировка ключей избавляет результат от порядка словарей и машины разработчика,
    завершающий перевод строки — как у любого текстового файла в репозитории.
    """
    schema = app.openapi()
    identifiers = operation_ids(schema)
    duplicates = sorted({name for name in identifiers if identifiers.count(name) > 1})
    if duplicates:
        raise ValueError(f"В спецификации есть повторяющиеся operationId: {', '.join(duplicates)}")
    return json.dumps(schema, sort_keys=True, indent=2, ensure_ascii=False) + "\n"


def export_openapi(app: FastAPI, path: Path) -> str:
    """Записывает спецификацию в файл и возвращает записанный текст."""
    text = serialize_openapi(app)
    path.write_bytes(text.encode("utf-8"))
    return text


DIFF_LINE_LIMIT = 40


@dataclass(frozen=True)
class ContractCheck:
    """Результат сравнения файла контракта со спецификацией из текущего кода."""

    path: Path
    is_up_to_date: bool
    # Описание расхождения (краткий diff); пусто, если файл актуален.
    report: str


def _short_diff(actual: str, expected: str) -> str:
    lines = list(
        difflib.unified_diff(
            actual.splitlines(),
            expected.splitlines(),
            fromfile="openapi.json (в репозитории)",
            tofile="openapi.json (из кода)",
            lineterm="",
            n=1,
        )
    )
    if len(lines) > DIFF_LINE_LIMIT:
        lines = [*lines[:DIFF_LINE_LIMIT], f"… (diff обрезан до {DIFF_LINE_LIMIT} строк)"]
    return "\n".join(lines)


def check_openapi(app: FastAPI, path: Path) -> ContractCheck:
    """Побайтно сравнивает файл контракта со спецификацией из кода."""
    expected = serialize_openapi(app)
    try:
        actual_bytes = path.read_bytes()
    except FileNotFoundError:
        return ContractCheck(path, False, f"Файл {path} не найден.")
    except OSError as error:  # например, нет прав на чтение
        return ContractCheck(path, False, f"Файл {path} не удалось прочитать: {error}")
    if actual_bytes == expected.encode("utf-8"):
        return ContractCheck(path, True, "")
    return ContractCheck(
        path, False, _short_diff(actual_bytes.decode("utf-8", errors="replace"), expected)
    )
