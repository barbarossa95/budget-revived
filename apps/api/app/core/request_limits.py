"""Лимит тела запроса: константа, текст ошибки и ASGI-middleware."""

from fastapi import HTTPException, status
from fastapi.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MAX_REQUEST_BODY_BYTES = 64 * 1024
REQUEST_TOO_LARGE_DETAIL = f"Тело запроса превышает {MAX_REQUEST_BODY_BYTES // 1024} КиБ"


class RequestBodyTooLarge(HTTPException):
    """Тело превысило лимит при чтении; `ExceptionMiddleware` превращает его в JSON 413."""

    def __init__(self) -> None:
        super().__init__(status.HTTP_413_CONTENT_TOO_LARGE, REQUEST_TOO_LARGE_DETAIL)


def _declared_length(scope: Scope) -> int | None:
    """Размер тела из заголовка `Content-Length`; `None`, если заголовка нет или он не число."""
    for name, value in scope["headers"]:
        if name == b"content-length":
            try:
                return int(value)
            except ValueError:
                return None
    return None


class BodySizeLimitMiddleware:
    """Отвечает 413 в проектной форме ошибки на тело запроса больше `MAX_REQUEST_BODY_BYTES`.

    Встроенный `max_body_size` FastAPI не используется: его middleware стоит вне
    пользовательских и подменяет ответ своим текстовым `413 Content Too Large` без
    заголовков CORS. Этот middleware подключается внутри CORS, поэтому ответ 413
    проходит через него и получает заголовки CORS, как любой другой.

    Два пути — одна форма ответа:

    1. Заголовок `Content-Length` больше лимита: ответ отправляется сразу, тело не
       читается — лимит срабатывает раньше любого маршрута, даже несуществующего.
    2. Иначе (в том числе при потоковой передаче) подсчитываются байты сообщений
       `http.request`, и при превышении из чтения тела поднимается `RequestBodyTooLarge`.
       Считает только тот, кто читает: путь, которому тело не нужно (выключенная заглушка
       разработки, несуществующий маршрут), не отсекает поток и отвечает как запросу без
       тела. Слив тела ради 413 позволил бы медленному клиенту удерживать ответ открытым.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        if (_declared_length(scope) or 0) > MAX_REQUEST_BODY_BYTES:
            response = JSONResponse(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                content={"detail": REQUEST_TOO_LARGE_DETAIL},
            )
            await response(scope, receive, send)
            return

        received = 0

        async def counted_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > MAX_REQUEST_BODY_BYTES:
                    raise RequestBodyTooLarge
            return message

        await self.app(scope, counted_receive, send)
