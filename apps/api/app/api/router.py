"""Агрегирующий маршрутизатор: все маршруты API подключаются сюда."""

from fastapi import APIRouter

from app.api.health import router as health_router

API_PREFIX = "/api"

api_router = APIRouter()
api_router.include_router(health_router)
