"""Агрегирующий маршрутизатор: все маршруты API подключаются сюда."""

from fastapi import APIRouter

from app.api.accounts import router as accounts_router
from app.api.auth import router as auth_router
from app.api.health import router as health_router
from app.api.operations import router as operations_router
from app.api.sharing import router as sharing_router

API_PREFIX = "/api"

api_router = APIRouter()
api_router.include_router(health_router)
api_router.include_router(auth_router)
api_router.include_router(accounts_router, prefix="/accounts")
api_router.include_router(sharing_router)
api_router.include_router(operations_router)
