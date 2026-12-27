"""Тесты строгого разбора JSON-тела: `NaN`, `Infinity` и `-Infinity` — ошибка разбора (422)."""

import json
import uuid

import pytest
from fastapi import FastAPI

from app.core.json_body import json_loads_strict
from tests.helpers import Api
from tests.sharing import JOIN_PATH
from tests.telegram import POLL_PATH

JSON_CONTENT_TYPE = {"Content-Type": "application/json"}
# Тело с одной константой — и ошибка, которую ждёт от него любой маршрут с телом.
NAN_BODY = b'{"x": NaN}'
NAN_ERROR = {
    "type": "json_invalid",
    "loc": ["body", NAN_BODY.index(b"NaN")],
    "msg": "JSON decode error",
    "input": {},
    "ctx": {"error": "Invalid constant: NaN"},
}


def body_operations(app: FastAPI) -> list[tuple[str, str]]:
    """Операции контракта с телом запроса: `(метод, путь)`, по алфавиту."""
    return sorted(
        (method, path)
        for path, item in app.openapi()["paths"].items()
        for method, operation in item.items()
        if operation.get("requestBody")
    )


async def test_non_finite_constants_in_body_get_the_standard_422(api: Api) -> None:
    """`NaN`, `Infinity` и `-Infinity` в теле — не JSON (RFC 8259): любой маршрут с телом
    отвечает стандартным 422 `json_invalid` с позицией константы — как любой некорректный
    JSON, — а не 500, и значение не доходит до валидации и базы. Перебираются все операции
    контракта с телом (заглушка входа включена), поэтому маршрутизатор, забывший строгий
    разбор, виден сразу. Константа внутри строки — не константа."""
    async with api(app_env="dev", dev_auth_enabled=True) as (app, client):
        operations = body_operations(app)
        rejected = [
            await client.request(
                method.upper(),
                # Оба параметра пути контракта: `{account_id}` и `{operation_id}`.
                path.format(account_id=uuid.uuid4(), operation_id=uuid.uuid4()),
                content=NAN_BODY,
                headers=JSON_CONTENT_TYPE,
            )
            for method, path in operations
        ]
        # Прочие константы — на получении токена: единственный маршрут входа с телом.
        other_constants = [
            await client.post(POLL_PATH, content=body, headers=JSON_CONTENT_TYPE)
            for body in (b'{"x": Infinity}', b'{"x": -Infinity}')
        ]

    # Маршруты с телом — не только вход: без этой проверки перебор мог бы быть пустым.
    assert {"/api/auth/dev", "/api/auth/telegram/poll", JOIN_PATH} <= {
        path for _, path in operations
    }
    for (method, path), response in zip(operations, rejected, strict=True):
        assert (response.status_code, response.json()) == (422, {"detail": [NAN_ERROR]}), (
            method,
            path,
            response.text,
        )
    for response, constant in zip(other_constants, ("Infinity", "-Infinity"), strict=True):
        assert response.status_code == 422, response.text
        assert response.json()["detail"][0]["ctx"]["error"] == f"Invalid constant: {constant}"
        assert response.json()["detail"][0]["loc"] == ["body", 6]

    with pytest.raises(json.JSONDecodeError) as inside_string:
        json_loads_strict(b'{"x": "NaN", "y": NaN}')
    assert inside_string.value.pos == len(b'{"x": "NaN", "y": ')
