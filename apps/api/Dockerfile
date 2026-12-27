# Образ API. Контекст сборки — корень репозитория (задаёт docker-compose.yml), поэтому
# пути в COPY начинаются с apps/api.
#
# Настройки сервис получает переменными окружения (env_file в docker-compose.yml): файла .env
# в образе нет, а переменные окружения и так имеют перед ним приоритет. Один процесс: опрос
# сообщений бота идёт в процессе приложения (README, «Один процесс»).

# Версия uv — та же, что в локальной разработке: `uv sync --locked` ведёт себя одинаково.
FROM python:3.13-slim-bookworm
COPY --from=ghcr.io/astral-sh/uv:0.12.7 /uv /uvx /bin/
# UV_PYTHON_PREFERENCE=only-system — Python берётся из образа, uv не загружает свой.
# UV_LINK_MODE=copy — кэш смонтирован отдельным томом, жёсткие ссылки из него невозможны.
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_PREFERENCE=only-system
WORKDIR /app

# Зависимости отдельным слоем: пока не изменились pyproject.toml и uv.lock, слой переиспользуется.
COPY apps/api/pyproject.toml apps/api/uv.lock ./
RUN --mount=type=cache,id=budget-api-uv,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project

COPY apps/api/app app
COPY apps/api/alembic alembic
COPY apps/api/alembic.ini ./
RUN --mount=type=cache,id=budget-api-uv,target=/root/.cache/uv uv sync --locked --no-dev

ENV PATH="/app/.venv/bin:$PATH"
EXPOSE 8000

# Каталог базы — с правами 700, как у сервиса: именованный том при первом создании наследует
# права точки монтирования, иначе Docker создаёт его общедоступным (755). Файлы базы (600)
# создаёт сам сервис.
RUN mkdir -m 700 /app/data

# Перед стартом применяются миграции: приложение само их при старте не применяет, а без них
# маршруты отвечают 500. Неудачная миграция останавливает контейнер; миграции SQLite выполняются
# в одной транзакции, поэтому база остаётся в прежнем состоянии.
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port 8000"]
