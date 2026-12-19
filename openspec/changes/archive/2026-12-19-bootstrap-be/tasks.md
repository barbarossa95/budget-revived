# Tasks

## 1. Корень монорепозитория

- [x] 1.1 Создать `.gitignore` (`.venv/`, `__pycache__/`, кэши pytest/mypy/ruff, `apps/api/data/`, `.env`, `node_modules/`, `dist/`, `.DS_Store`) и `.editorconfig` (UTF-8, LF, 2 пробела для JS/JSON/YAML/Markdown, 4 для Python, завершающий перевод строки); проверить: `git check-ignore` срабатывает для `apps/api/data/app.db`, `apps/api/.env`, `apps/api/.venv/bin/python`, `node_modules/x`.
- [x] 1.2 Создать корневой `package.json` (private, `packageManager: pnpm@10.x`) и `pnpm-workspace.yaml` (`apps/*`); проверить: `pnpm install` в корне завершается без ошибок.

## 2. Каркас API

- [x] 2.1 Создать проект uv в `apps/api` (`pyproject.toml`, Python 3.13, `.python-version`): зависимости fastapi, uvicorn, sqlalchemy, aiosqlite, alembic, pydantic-settings; dev-зависимости pytest, pytest-asyncio, httpx, ruff, mypy; проверить: `uv sync` в `apps/api` завершается успешно и создаёт `uv.lock`.
- [x] 2.2 Добавить `app/core/config.py` с настройками (`APP_ENV`, `DATABASE_URL`, `CORS_ORIGINS`, `LOG_LEVEL`) и `.env.example`; проверить unit-тестами: значения по умолчанию (в том числе `sqlite+aiosqlite:///./data/app.db` и `http://localhost:5173`) и переопределение переменными окружения.
- [x] 2.3 Добавить `app/models/base.py` с декларативным `Base`; проверить: `uv run python -c "from app.models.base import Base; print(Base.metadata)"` в `apps/api` выводит метаданные без ошибок.
- [x] 2.4 Реализовать фабрику `create_app()` в `app/main.py`: заголовок и версия, CORS из настроек, lifespan, агрегирующий `app/api/router.py` под префиксом `/api`, документация только вне `prod`, генерация `operationId` из метода и пути; проверить тестами: в `dev` `/api/docs` отвечает 200 и содержит заголовок CORS для разрешённого источника, в `prod` `/api/docs` и `/api/openapi.json` отвечают 404.

## 3. База данных и миграции

- [x] 3.1 Добавить `app/core/db.py`: создание движка и фабрики сессий в lifespan, прагмы SQLite (`foreign_keys=ON`, `journal_mode=WAL`), зависимость `get_session`, создание каталога для файла базы; проверить тестом: на соединении из приложения `PRAGMA foreign_keys` возвращает 1, `PRAGMA journal_mode` — `wal`.
- [x] 3.2 Инициализировать Alembic на асинхронном шаблоне (`apps/api/alembic`), `env.py` берёт `DATABASE_URL` из настроек и `Base.metadata`; проверить: `uv run alembic upgrade head` и `uv run alembic downgrade base` на чистой временной базе завершаются успешно (создаётся только `alembic_version`).
- [x] 3.3 Добавить тестовую инфраструктуру в `tests/conftest.py`: приложение с тестовыми настройками, временный файл SQLite на сессию, применение миграций, `AsyncClient`; проверить: smoke-тест выполняет `SELECT 1` через сессию приложения и проходит, файл базы создаётся во временном каталоге, а не в `apps/api/data`.

## 4. Эндпоинт здоровья

- [x] 4.1 Добавить модели ответа и маршрут `GET /api/health` в `app/api/health.py`: `SELECT 1`, 200 `{"status": "ok", "database": "ok"}`, при ошибке — логирование и 503 `{"status": "degraded", "database": "unavailable"}`; проверить тестами сценарии из `specs/service-health/spec.md`: «Сервис и база данных доступны», «База данных недоступна», «Ответ не содержит внутренних сведений».

## 5. Контракт OpenAPI

- [x] 5.1 Добавить модуль `app/core/openapi.py` с детерминированной сериализацией (`sort_keys=True`, `indent=2`, `ensure_ascii=False`, завершающий перевод строки) и точку входа `api-export-openapi`; проверить тестами: повторная генерация даёт идентичный текст, текст содержит путь `/api/health` с `operationId` `getHealth`, все `operationId` различны.
- [x] 5.2 Добавить точку входа `api-check-openapi`: побайтное сравнение с `apps/api/openapi.json`, при расхождении — краткий diff, подсказка выполнить `pnpm openapi:export`, код выхода 1; проверить тестами: совпадающий файл → код 0, изменённый вручную файл → код 1 и сообщение об экспорте.
- [x] 5.3 Сгенерировать и зафиксировать `apps/api/openapi.json`; проверить: `uv run api-check-openapi` завершается с кодом 0, повторный `uv run api-export-openapi` оставляет `git diff` пустым.

## 6. Качество, корневые скрипты и документация

- [x] 6.1 Настроить ruff (правила E, F, W, I, UP, B, SIM, RUF, длина строки 100, `ruff format`) и mypy (строгий режим для `app/`, базовый для `tests/`); проверить: `uv run ruff check .`, `uv run ruff format --check .` и `uv run mypy .` в `apps/api` завершаются без ошибок.
- [x] 6.2 Объявить точки входа в `pyproject.toml` (`api-dev`, `api-export-openapi`, `api-check-openapi`) и корневые скрипты в `package.json` (`dev`, `test`, `lint`, `typecheck`, `openapi:export`, `openapi:check`, `check`), запускающие API с `apps/api` в качестве рабочей папки; проверить: каждая корневая команда выполняется из корня репозитория, а `pnpm openapi:export` обновляет именно `apps/api/openapi.json`.
- [x] 6.3 Написать `README.md` на русском: требования (uv, pnpm, Python 3.13), установка, запуск, миграции, команды проверок и правило контракта (после изменения API выполнять `pnpm openapi:export`); проверить: команды из README выполнены в рабочей копии подряд и работают как описано.

## 7. Интеграционная проверка

- [x] 7.1 Выполнить `pnpm check` в неизменённой рабочей копии; проверить: lint, формат, типы, тесты и проверка контракта проходят, код выхода 0.
- [x] 7.2 Временно изменить маршрут (например, добавить поле в модель ответа здоровья) и выполнить `pnpm check`; проверить: команда падает с сообщением о необходимости экспорта, после `pnpm openapi:export` снова проходит; вернуть изменение обратно и восстановить `apps/api/openapi.json` повторным экспортом.
- [x] 7.3 Запустить `pnpm dev` и выполнить `curl -i localhost:8000/api/health`; проверить: ответ 200 `{"status": "ok", "database": "ok"}`; повторить с `DATABASE_URL`, указывающей на недоступный путь, — ответ 503 `{"status": "degraded", "database": "unavailable"}` без внутренних сведений.

## 8. Исправления по итогам ревью

- [x] 8.1 CORS больше не fail-open: каждый источник `CORS_ORIGINS` проверяется при старте (схема `http`/`https`, хост, необязательный порт; `*`, путь, `null` и запись без схемы — ошибка запуска), настройка различает «не задано» и «задано»: без значения в `dev`/`test` разрешён `http://localhost:5173`, в `prod` — ошибка запуска; проверить тестами: `*` и ошибочные записи отклоняются, `prod` без `CORS_ORIGINS` не запускается, явные источники в `prod` работают, preflight от чужого источника не получает `access-control-allow-origin`.
- [x] 8.2 Шаблон ревизии `alembic/script.py.mako` импортирует `sqlalchemy as sa`; проверить тестом: во временном каталоге автогенерируется ревизия по однодневной модели и применяется (`upgrade head`) без `NameError`, в репозитории не остаётся файлов.
- [x] 8.3 Миграции в пакетном режиме (`render_as_batch=True` в обоих `context.configure` в `alembic/env.py`) и соглашение об именах ограничений в `Base`; проверить тем же тестом: после изменения модели автогенерация выдаёт `op.batch_alter_table`, миграция и откат применяются, ограничение создаётся с именем `uq_probe_name`.
- [x] 8.4 `alembic.ini` содержит только ASCII; проверить тестом `isascii()` и запуском `alembic upgrade head` с `LC_ALL=C` на временной базе (также выполнено вручную из корня репозитория).
- [x] 8.5 Пути не зависят от текущего каталога: `.env`, база по умолчанию и относительные пути SQLite отсчитываются от `apps/api`, `alembic.ini` использует `%(here)s`, uvicorn следит за `apps/api/app`; `.gitignore` дополнен (`/data/`, `*.db`, `*.db-*`, `.env.*`, `!.env.example`); проверить тестами (запуск из «чужого» каталога, alembic из корня репозитория, `git check-ignore`) и вручную: `api-dev`, запущенный из корня, создаёт базу в `apps/api/data`.
- [x] 8.6 Сценарии контракта покрыты тестами: зафиксированный `openapi.json` побайтно равен сгенерированному; пробный маршрут только из тестового модуля (параметр пути, тело, модель ответа, 503) попадает в экспорт со схемами, а реальное приложение и контракт не меняются; `api-check-openapi` возвращает 0 при актуальном файле и ненулевой код при изменённом эндпоинте; `check` в `package.json` содержит `openapi:check`; проверить: соответствующие тесты в `tests/test_openapi.py` и `tests/test_scripts.py` проходят, `openapi.json` не переэкспортирован.
- [x] 8.7 Пока база недоступна, `GET /api/health` пишет в журнал одну строку с классом и сообщением ошибки, полный трейсбек — только при `DEBUG`; проверить тестами: три запроса дают три строки без `Traceback`, при уровне `DEBUG` детали записываются.
- [x] 8.8 Права на файлы: umask процесса `0077` при старте приложения и в окружении миграций, каталог базы `0700`, файлы базы, `-wal` и `-shm` — `0600`; в README описано `chmod 600` для `.env`; проверить тестами (права файлов после запуска приложения и после `alembic upgrade head` в отдельном процессе) и вручную при запуске `pnpm dev`.
- [x] 8.9 Необработанные исключения возвращают `500` с JSON `{"detail": "Internal Server Error"}` без внутренних сведений; проверить тестом с маршрутом, падающим `RuntimeError`: тело ответа и код, отсутствие текста ошибки, одна строка в журнале.
- [x] 8.10 Добавлен `.gitattributes` (`* text=auto eol=lf`, файлы блокировок и `openapi.json` — текст с LF); проверить: `git check-attr` показывает `text`/`eol: lf`, `git ls-files --eol` — только LF.
- [x] 8.11 Все скрипты в корневом `package.json` запускают uv с `--locked`; проверить тестом на содержимое `package.json` и командой `uv lock --check`.
- [x] 8.12 Мелкие замечания: соединение `sqlite3` в тестах закрывается, тест прагм держит два соединения открытыми одновременно, исправлен комментарий к RUF001–RUF003 и выравнивание таблицы в README, в docstring `get_session` указана явная необходимость `session.commit()`, включены правила `S` (bandit), автоматическая настройка телеметрии OpenTelemetry по окружению отключена; проверить: `pnpm check` (ruff с правилами `S`, mypy, тесты) проходит без ошибок.
- [x] 8.13 Команды контракта не зависят от окружения: `api-export-openapi` и `api-check-openapi` собирают приложение с нейтральными настройками (`tooling_settings()` — значения по умолчанию, заданные явно), а отказ «`prod` без `CORS_ORIGINS`» перенесён со сборки приложения на его запуск (lifespan вызывает `Settings.validate_for_startup()`, причина пишется в журнал отдельной строкой); проверить тестами: при `APP_ENV=prod` без `CORS_ORIGINS` обе команды завершаются с кодом 0, lifespan падает с сообщением про `CORS_ORIGINS` до создания базы (собранное приложение при этом закрыто для всех источников), настоящий `uvicorn app.main:app` не начинает обслуживать запросы и завершается с ненулевым кодом, а с явными источниками — запускается; вручную: `APP_ENV=prod pnpm check` завершается с кодом 0.
- [x] 8.14 Миграции SQLite атомарны: движок миграций работает в режиме транзакционного DDL по рецепту SQLAlchemy (`connect`: `isolation_level = None`; `begin`: явный `BEGIN` перед первым оператором транзакции) и `context.configure(transactional_ddl=True)`; проверить тестом во временном каталоге и временной базе: после ошибки в операторе, следующем за `op.batch_alter_table`, в базе нет `_alembic_tmp_items`, таблица, версия и данные не изменились, повтор с той же ошибкой падает на своём операторе (а не с «already exists»), после исправления миграция применяется.
- [x] 8.15 Адреса базы в памяти не привязываются к `apps/api`: `file::memory:…` и адреса с параметром `mode=memory` остаются без изменений (ранее `file::memory:?cache=shared` превращался в файл `…/apps/api/:memory:`); проверить тестами: такие адреса не меняются в `Settings`, подключение по `file::memory:?cache=shared&uri=true` открывает базу в памяти (`PRAGMA database_list`) и не создаёт файлов.
- [x] 8.16 Источник CORS нормализуется: схема и хост приводятся к нижнему регистру, порт не меняется; проверить тестами: `http://LocalHost:5173` и `HTTP://localhost:5173` принимаются и превращаются в `http://localhost:5173`, preflight и запрос с заголовком `Origin` в нижнем регистре получают `access-control-allow-origin`.
- [x] 8.17 Добавлен тест `git check-ignore`, которого не было за формулировками 1.1 и 8.5 (`tests/test_repo_hygiene.py`): `data/app.db`, `apps/api/data/app.db`, `apps/api/data/x.db-wal`, `apps/api/.env`, `apps/api/.venv/bin/python`, `node_modules/x`, `.env.production` игнорируются, `.env.example` и `apps/web/src/data/x.ts` — нет; проверить: `pnpm test` проходит.
- [x] 8.18 Таблица команд в README выровнена (строки `pnpm test` и `pnpm openapi:check` были на пробел короче остальных); проверить: во всех строках таблицы ячейки одного столбца имеют одинаковую ширину.

## Workflow follow-up

- После реализации и проверки заархивировать изменение (`openspec archive bootstrap-be`); следующее изменение — `bootstrap-fe`.
