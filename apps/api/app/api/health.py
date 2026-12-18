"""Эндпоинт здоровья сервиса: доступность API и базы данных."""

import logging
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session

logger = logging.getLogger(__name__)

router = APIRouter()


class HealthResponse(BaseModel):
    """Сервис и база данных доступны."""

    status: Literal["ok"]
    database: Literal["ok"]


class HealthDegradedResponse(BaseModel):
    """Сервис отвечает, но база данных недоступна."""

    status: Literal["degraded"]
    database: Literal["unavailable"]


@router.get(
    "/health",
    summary="Проверка здоровья",
    response_model=HealthResponse,
    responses={503: {"model": HealthDegradedResponse, "description": "База данных недоступна"}},
)
async def get_health(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> HealthResponse | JSONResponse:
    """Проверяет, что API отвечает и база данных выполняет запросы (`SELECT 1`)."""
    try:
        await session.execute(text("SELECT 1"))
    except (SQLAlchemyError, OSError):
        # Детали ошибки — только в серверный лог, не в ответ.
        logger.exception("Проверка здоровья: база данных недоступна")
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content=HealthDegradedResponse(status="degraded", database="unavailable").model_dump(),
        )
    return HealthResponse(status="ok", database="ok")
