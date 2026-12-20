"""Строгий разбор JSON-тела запроса: `NaN`, `Infinity` и `-Infinity` — ошибка разбора.

`json.loads` принимает эти три константы (расширение Python, которого нет в RFC 8259), и
такое тело проходило дальше: значение попадало в эхо ошибки валидации, а ответ 422
кодируется уже по стандарту (`allow_nan=False`) — запрос оканчивался 500. Теперь такая
константа — та же ошибка разбора, что и любой некорректный JSON: FastAPI собирает из
`json.JSONDecodeError` стандартный 422 `json_invalid`, а значение не доходит ни до
валидации, ни до кода записи в базу.
"""

import json
from collections.abc import Callable, Coroutine
from typing import Any, NoReturn

from fastapi import Request, Response
from fastapi.routing import APIRoute


def _constant_position(text: str, constant: str) -> int:
    """Позиция первой `constant` вне строковых литералов.

    Декодер вызывает обработчик константы с её текстом, но без позиции. До константы
    декодер уже разобрал всё предшествующее, а вне строк в корректном JSON нет букв,
    кроме `true`, `false`, `null` и самих констант, — значит первая запись `constant`
    вне строк стоит ровно на месте константы.
    """
    in_string = escaped = False
    for position, character in enumerate(text):
        if in_string:
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                in_string = False
        elif character == '"':
            in_string = True
        elif text.startswith(constant, position):
            return position
    return 0  # Недостижимо: декодер вызывает обработчик, только найдя константу.


def json_loads_strict(body: bytes) -> Any:
    """Разбирает JSON-тело как `json.loads`, но `NaN`, `Infinity` и `-Infinity` отвергает
    `json.JSONDecodeError` — с позицией константы, как у прочих ошибок разбора."""
    # Так же, как `json.loads` приходит к тексту из байтов: кодировка определяется
    # по содержимому (BOM, UTF-16/32), одиночные суррогаты сохраняются до pydantic.
    text = body.decode(json.detect_encoding(body), "surrogatepass")

    def reject_constant(constant: str) -> NoReturn:
        raise json.JSONDecodeError(
            f"Invalid constant: {constant}", text, _constant_position(text, constant)
        )

    return json.loads(text, parse_constant=reject_constant)


class StrictJSONRequest(Request):
    """Запрос, чьё JSON-тело разбирается `json_loads_strict`.

    Объект запроса создаёт Starlette, а `request.json()` FastAPI вызывает у того объекта,
    который получил обработчик маршрута, — поэтому маршрут передаёт обработчику
    собственный запрос с теми же областью ASGI и каналом чтения тела.
    """

    async def json(self) -> Any:
        return json_loads_strict(await self.body())


class StrictJSONRoute(APIRoute):
    """Маршрут, чьё JSON-тело разбирается `json_loads_strict`.

    Класс задаётся параметром `route_class` каждого маршрутизатора API: при
    `include_router` маршрут сохраняет класс своего маршрутизатора.
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle_request = super().get_route_handler()

        async def handle_strict_json(request: Request) -> Response:
            return await handle_request(StrictJSONRequest(request.scope, request.receive))

        return handle_strict_json
