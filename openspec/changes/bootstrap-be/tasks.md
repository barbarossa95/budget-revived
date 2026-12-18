# Tasks

## 1. Корень монорепозитория

- [ ] 1.1 Создать `.gitignore` (`.venv/`, `__pycache__/`, кэши pytest/mypy/ruff, `apps/api/data/`, `.env`, `node_modules/`, `dist/`, `.DS_Store`) и `.editorconfig` (UTF-8, LF, 2 пробела для JS/JSON/YAML/Markdown, 4 для Python, завершающий перевод строки); проверить: `git check-ignore` срабатывает для `apps/api/data/app.db`, `apps/api/.env`, `apps/api/.venv/bin/python`, `node_modules/x`.
- [ ] 1.2 Создать корневой `package.json` (private, `packageManager: pnpm@10.x`) и `pnpm-workspace.yaml` (`apps/*`); проверить: `pnpm install` в корне завершается без ошибок.

## 2. Каркас API

- [ ] 2.1 Создать проект uv в `apps/api` (`pyproject.toml`, Python 3.13, `.python-version`): зависимости fastapi, uvicorn, sqlalchemy, aiosqlite, alembic, pydantic-settings; dev-зависимости pytest, pytest-asyncio, httpx, ruff, mypy; проверить: `uv sync` в `apps/api` завершается успешно и создаёт `uv.lock`.
- [ ] 2.2 Добавить `app/core/config.py` с настройками (`APP_ENV`, `DATABASE_URL`, `CORS_ORIGINS`, `LOG_LEVEL`) и `.env.example`; проверить unit-тестами: значения по умолчанию (в том числе `sqlite+aiosqlite:///./data/app.db` и `http://localhost:5173`) и переопределение переменными окружения.
- [ ] 2.3 Добавить `app/models/base.py` с декларативным `Base`; проверить: `uv run python -c "from app.models.base import Base; print(Base.metadata)"` в `apps/api` выводит метаданные без ошибок.
- [ ] 2.4 Реализовать фабрику `create_app()` в `app/main.py`: заголовок и версия, CORS из настроек, lifespan, агрегирующий `app/api/router.py` под префиксом `/api`, документация только вне `prod`, генерация `operationId` из метода и пути; проверить тестами: в `dev` `/api/docs` отвечает 200 и содержит заголовок CORS для разрешённого источника, в `prod` `/api/docs` и `/api/openapi.json` отвечают 404.

## 3. База данных и миграции

- [ ] 3.1 Добавить `app/core/db.py`: создание движка и фабрики сессий в lifespan, прагмы SQLite (`foreign_keys=ON`, `journal_mode=WAL`), зависимость `get_session`, создание каталога для файла базы; проверить тестом: на соединении из приложения `PRAGMA foreign_keys` возвращает 1, `PRAGMA journal_mode` — `wal`.
- [ ] 3.2 Инициализировать Alembic на асинхронном шаблоне (`apps/api/alembic`), `env.py` берёт `DATABASE_URL` из настроек и `Base.metadata`; проверить: `uv run alembic upgrade head` и `uv run alembic downgrade base` на чистой временной базе завершаются успешно (создаётся только `alembic_version`).
- [ ] 3.3 Добавить тестовую инфраструктуру в `tests/conftest.py`: приложение с тестовыми настройками, временный файл SQLite на сессию, применение миграций, `AsyncClient`; проверить: smoke-тест выполняет `SELECT 1` через сессию приложения и проходит, файл базы создаётся во временном каталоге, а не в `apps/api/data`.

## 4. Эндпоинт здоровья

- [ ] 4.1 Добавить модели ответа и маршрут `GET /api/health` в `app/api/health.py`: `SELECT 1`, 200 `{"status": "ok", "database": "ok"}`, при ошибке — логирование и 503 `{"status": "degraded", "database": "unavailable"}`; проверить тестами сценарии из `specs/service-health/spec.md`: «Сервис и база данных доступны», «База данных недоступна», «Ответ не содержит внутренних сведений».

## 5. Контракт OpenAPI

- [ ] 5.1 Добавить модуль `app/core/openapi.py` с детерминированной сериализацией (`sort_keys=True`, `indent=2`, `ensure_ascii=False`, завершающий перевод строки) и точку входа `api-export-openapi`; проверить тестами: повторная генерация даёт идентичный текст, текст содержит путь `/api/health` с `operationId` `getHealth`, все `operationId` различны.
- [ ] 5.2 Добавить точку входа `api-check-openapi`: побайтное сравнение с `apps/api/openapi.json`, при расхождении — краткий diff, подсказка выполнить `pnpm openapi:export`, код выхода 1; проверить тестами: совпадающий файл → код 0, изменённый вручную файл → код 1 и сообщение об экспорте.
- [ ] 5.3 Сгенерировать и зафиксировать `apps/api/openapi.json`; проверить: `uv run api-check-openapi` завершается с кодом 0, повторный `uv run api-export-openapi` оставляет `git diff` пустым.

## 6. Качество, корневые скрипты и документация

- [ ] 6.1 Настроить ruff (правила E, F, W, I, UP, B, SIM, RUF, длина строки 100, `ruff format`) и mypy (строгий режим для `app/`, базовый для `tests/`); проверить: `uv run ruff check .`, `uv run ruff format --check .` и `uv run mypy .` в `apps/api` завершаются без ошибок.
- [ ] 6.2 Объявить точки входа в `pyproject.toml` (`api-dev`, `api-export-openapi`, `api-check-openapi`) и корневые скрипты в `package.json` (`dev`, `test`, `lint`, `typecheck`, `openapi:export`, `openapi:check`, `check`), запускающие API с `apps/api` в качестве рабочей папки; проверить: каждая корневая команда выполняется из корня репозитория, а `pnpm openapi:export` обновляет именно `apps/api/openapi.json`.
- [ ] 6.3 Написать `README.md` на русском: требования (uv, pnpm, Python 3.13), установка, запуск, миграции, команды проверок и правило контракта (после изменения API выполнять `pnpm openapi:export`); проверить: команды из README выполнены в рабочей копии подряд и работают как описано.

## 7. Интеграционная проверка

- [ ] 7.1 Выполнить `pnpm check` в неизменённой рабочей копии; проверить: lint, формат, типы, тесты и проверка контракта проходят, код выхода 0.
- [ ] 7.2 Временно изменить маршрут (например, добавить поле в модель ответа здоровья) и выполнить `pnpm check`; проверить: команда падает с сообщением о необходимости экспорта, после `pnpm openapi:export` снова проходит; вернуть изменение обратно и восстановить `apps/api/openapi.json` повторным экспортом.
- [ ] 7.3 Запустить `pnpm dev` и выполнить `curl -i localhost:8000/api/health`; проверить: ответ 200 `{"status": "ok", "database": "ok"}`; повторить с `DATABASE_URL`, указывающей на недоступный путь, — ответ 503 `{"status": "degraded", "database": "unavailable"}` без внутренних сведений.

## Workflow follow-up

- После реализации и проверки заархивировать изменение (`openspec archive bootstrap-be`); следующее изменение — `bootstrap-fe`.
