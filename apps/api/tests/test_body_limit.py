"""Тесты лимита тела запроса — сценарии требования «Размер тела запроса ограничен»."""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from pydantic import BaseModel
from starlette.middleware.cors import CORSMiddleware
from starlette.types import Message, Receive, Scope, Send

from app.api.router import API_PREFIX
from app.core.request_limits import (
    MAX_REQUEST_BODY_BYTES,
    REQUEST_TOO_LARGE_DETAIL,
    BodySizeLimitMiddleware,
    RequestBodyTooLarge,
)
from app.main import create_app
from tests.helpers import BASE_URL, DEFAULT_CORS_ORIGINS, make_test_settings, running

ECHO_PATH = f"{API_PREFIX}/echo"
JSON_HEADERS = {"Content-Type": "application/json"}
TOO_LARGE_BODY = {"detail": REQUEST_TOO_LARGE_DETAIL}


class EchoRequest(BaseModel):
    """Тело пробного маршрута: строка произвольной длины."""

    payload: str


def json_body(total_bytes: int) -> bytes:
    """Корректный JSON `{"payload": "…"}` ровно `total_bytes` байт."""
    overhead = len(b'{"payload":""}')
    payload = "x" * (total_bytes - overhead)
    body = json.dumps({"payload": payload}, separators=(",", ":")).encode("ascii")
    assert len(body) == total_bytes
    return body


async def in_chunks(data: bytes, chunk_size: int = 8192) -> AsyncIterator[bytes]:
    for start in range(0, len(data), chunk_size):
        yield data[start : start + chunk_size]


def app_with_echo_route() -> FastAPI:
    """Собранное приложение с пробным POST-маршрутом, читающим JSON-тело.

    Маршрут записывает длину принятой строки в `app.state.echo_lengths` — так видно,
    дошёл ли запрос до обработчика.
    """
    app = create_app(make_test_settings())
    app.state.echo_lengths = []

    @app.post(ECHO_PATH)
    async def echo(request: EchoRequest) -> dict[str, int]:
        app.state.echo_lengths.append(len(request.payload))
        return {"length": len(request.payload)}

    return app


@asynccontextmanager
async def echo_client() -> AsyncIterator[tuple[FastAPI, httpx.AsyncClient]]:
    app = app_with_echo_route()
    async with running(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
            yield app, client


def echo_headers(origin: str | None = DEFAULT_CORS_ORIGINS[0]) -> dict[str, str]:
    headers = dict(JSON_HEADERS)
    if origin is not None:
        headers["Origin"] = origin
    return headers


async def test_body_over_limit_with_content_length_is_refused() -> None:
    """Сценарий «Тело больше лимита» (заголовок `Content-Length`): 64 КиБ + 1 байт → 413
    в проектной форме ошибки, с заголовком CORS для разрешённого источника; обработчик
    маршрута не вызывается."""
    async with echo_client() as (app, client):
        response = await client.post(
            ECHO_PATH, content=json_body(MAX_REQUEST_BODY_BYTES + 1), headers=echo_headers()
        )

    assert response.status_code == 413
    assert response.headers["content-type"] == "application/json"
    assert response.json() == TOO_LARGE_BODY
    assert response.headers["access-control-allow-origin"] == DEFAULT_CORS_ORIGINS[0]
    assert app.state.echo_lengths == []


async def test_streamed_body_over_limit_is_refused() -> None:
    """Сценарий «Тело больше лимита» (потоковая передача без `Content-Length`): тот же
    статус, тело и заголовок CORS, что и при заявленной длине."""
    async with echo_client() as (app, client):
        response = await client.post(
            ECHO_PATH,
            content=in_chunks(json_body(MAX_REQUEST_BODY_BYTES + 1)),
            headers=echo_headers(),
        )

    # Проверка действительно идёт по потоковому пути: длина тела заранее не известна.
    assert "content-length" not in response.request.headers
    assert response.status_code == 413
    assert response.headers["content-type"] == "application/json"
    assert response.json() == TOO_LARGE_BODY
    assert response.headers["access-control-allow-origin"] == DEFAULT_CORS_ORIGINS[0]
    assert app.state.echo_lengths == []


@pytest.mark.parametrize("streamed", [False, True], ids=["content-length", "streamed"])
async def test_body_exactly_at_limit_is_processed(streamed: bool) -> None:
    """Сценарий «Тело в пределах лимита»: корректное JSON-тело ровно 64 КиБ → 200."""
    body = json_body(MAX_REQUEST_BODY_BYTES)
    content: Any = in_chunks(body) if streamed else body

    async with echo_client() as (app, client):
        response = await client.post(ECHO_PATH, content=content, headers=echo_headers())

    assert response.status_code == 200
    assert response.json() == {"length": MAX_REQUEST_BODY_BYTES - len(b'{"payload":""}')}
    assert app.state.echo_lengths == [MAX_REQUEST_BODY_BYTES - len(b'{"payload":""}')]


@pytest.mark.parametrize("app_env", ["dev", "test"])
async def test_health_is_not_affected(app_env: str) -> None:
    app = create_app(make_test_settings(app_env=app_env))
    async with running(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE_URL) as client:
            response = await client.get(f"{API_PREFIX}/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok"}


async def test_body_over_limit_on_unknown_path_is_refused_before_routing() -> None:
    """Сценарий «Лимит действует раньше маршрута»: 413, а не 404. Размер виден из
    заголовка `Content-Length`, поэтому ответ отправляется до выбора маршрута."""
    async with echo_client() as (_, client):
        response = await client.post(
            f"{API_PREFIX}/missing",
            content=json_body(MAX_REQUEST_BODY_BYTES + 1),
            headers=echo_headers(),
        )

    assert response.status_code == 413
    assert response.json() == TOO_LARGE_BODY
    assert response.headers["access-control-allow-origin"] == DEFAULT_CORS_ORIGINS[0]


async def test_streamed_body_over_limit_on_unknown_path_is_not_read() -> None:
    """Сценарий «Потоковое тело на пути без чтения» (несуществующий путь): без
    `Content-Length` предел срабатывает только при чтении тела, а несуществующий
    маршрут его не читает — 404, а не 413."""
    async with echo_client() as (_, client):
        response = await client.post(
            f"{API_PREFIX}/missing",
            content=in_chunks(json_body(MAX_REQUEST_BODY_BYTES + 1)),
            headers=echo_headers(),
        )

    assert "content-length" not in response.request.headers
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


async def test_body_over_limit_from_unknown_origin_gets_no_cors_headers() -> None:
    """Ответ 413 проходит через CORS, как любой другой: постороннему источнику заголовков нет."""
    async with echo_client() as (_, client):
        response = await client.post(
            ECHO_PATH,
            content=json_body(MAX_REQUEST_BODY_BYTES + 1),
            headers=echo_headers(origin="http://evil.example"),
        )

    assert response.status_code == 413
    assert response.json() == TOO_LARGE_BODY
    assert "access-control-allow-origin" not in response.headers


def test_cors_middleware_stays_outer_to_body_limit() -> None:
    """`add_middleware` ставит последний добавленный внешним: лимит тела добавлен раньше
    CORS, поэтому CORS стоит в стеке раньше (снаружи) и добавляет заголовки к ответу 413."""
    middlewares = create_app(make_test_settings()).user_middleware
    is_cors = [middleware.cls is CORSMiddleware for middleware in middlewares]
    is_limit = [middleware.cls is BodySizeLimitMiddleware for middleware in middlewares]

    assert is_cors.index(True) < is_limit.index(True)
    assert is_cors[0]


def http_scope(headers: list[tuple[bytes, bytes]]) -> dict[str, Any]:
    """ASGI-scope HTTP-запроса с заданными заголовками (в том виде, в каком их присылает сервер)."""
    return {"type": "http", "method": "POST", "path": ECHO_PATH, "headers": headers}


async def test_declared_length_over_limit_is_refused_without_reading_the_body() -> None:
    """Путь `Content-Length`: ответ формирует сам middleware — приложение не вызывается,
    тело не читается, то есть большой запрос не попадает в память."""
    sent: list[Message] = []
    inner_calls = 0

    async def receive() -> Message:
        raise AssertionError("Тело запроса не должно читаться")

    async def send(message: Message) -> None:
        sent.append(message)

    async def inner(scope: Scope, receive: Receive, send: Send) -> None:
        nonlocal inner_calls
        inner_calls += 1

    declared = str(MAX_REQUEST_BODY_BYTES + 1).encode("ascii")

    await BodySizeLimitMiddleware(inner)(http_scope([(b"content-length", declared)]), receive, send)

    assert inner_calls == 0
    assert [message["type"] for message in sent] == ["http.response.start", "http.response.body"]
    assert sent[0]["status"] == 413
    assert (b"content-type", b"application/json") in sent[0]["headers"]
    assert json.loads(sent[1]["body"]) == TOO_LARGE_BODY


@pytest.mark.parametrize(
    "headers",
    [[], [(b"content-length", b"not-a-number")]],
    ids=["no-header", "non-numeric-header"],
)
async def test_body_is_counted_when_length_is_not_declared(
    headers: list[tuple[bytes, bytes]],
) -> None:
    """Без числа в `Content-Length` (заголовка нет или он не число) размер узнаётся только
    при чтении: сообщение, с которым сумма байтов превысила лимит, прерывает чтение
    исключением вместо того, чтобы попасть в приложение."""
    half = MAX_REQUEST_BODY_BYTES // 2
    chunks = iter([b"x" * half, b"y" * half, b"z"])
    delivered: list[bytes] = []

    async def receive() -> Message:
        chunk = next(chunks)
        delivered.append(chunk)
        return {"type": "http.request", "body": chunk, "more_body": True}

    async def send(message: Message) -> None:
        pass  # Ответ из исключения формирует FastAPI — в этом тесте он не нужен.

    async def inner(scope: Scope, receive: Receive, send: Send) -> None:
        while True:
            await receive()

    with pytest.raises(RequestBodyTooLarge):
        await BodySizeLimitMiddleware(inner)(http_scope(headers), receive, send)

    # Чтение остановлено на первом же сообщении, с которым сумма превысила лимит:
    # приложение не получило ни байта сверх него.
    assert sum(len(chunk) for chunk in delivered) == MAX_REQUEST_BODY_BYTES + 1
