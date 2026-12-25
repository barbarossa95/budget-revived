# Design

## Context

Мотивация — в proposal.md; требования — в `specs/operations/spec.md` и `specs/account-balances/spec.md`. Ниже — только то, что определяет подход.

**Что уже есть (`apps/api`; изменения `bootstrap-be`, `telegram-auth-be`, `accounts-be` архивированы, `account-sharing-be` реализовано в рабочей копии и будет архивировано до начала этого изменения).**

- Защита маршрута — параметр `user: CurrentUser` (`app/api/deps.py`): без действительного токена любой маршрут отвечает 401 `{"detail": "Недействительный или просроченный токен"}` с `WWW-Authenticate: Bearer`. Там же — общие описания ответов `UNAUTHORIZED_TOKEN_RESPONSE` (401), `TOO_LARGE_RESPONSE` (413).
- `get_session` выдаёт одну сессию на запрос и не фиксирует изменения: пишущий маршрут вызывает `session.commit()` сам; фабрика сессий — `expire_on_commit=False`.
- Общие проверки доступа (`app/api/deps.py`, появились в `account-sharing-be`): `NOT_FOUND_DETAIL = "Not Found"`, `ACCOUNT_NOT_FOUND_DESCRIPTION`, `ACCOUNT_NOT_FOUND_RESPONSE`, фабрика `account_not_found()`, `async def get_visible_account(session, *, account_id, user_id) -> Account` — видимый счёт или 404. Это обычная функция, которую маршрут вызывает первым делом **внутри обработчика** (не зависимость FastAPI: зависимость выполнялась бы раньше проверки тела, и порядок «422 раньше 404» ломался бы). `require_owner` (403) этому изменению не нужен: участникам нужны полные права.
- `app/models/account.py`: `Account`, `AccountShare`, `owned_by(user_id)`, `visible_to(user_id)` — «владелец или участник», единственное место, где решается видимость, — `find_visible_account`, `is_owned_by`. `app/models/base.py`: `Base` с едиными именами ограничений (`pk_…`, `uq_…`, `ck_%(table_name)s_%(constraint_name)s`, `fk_…`, `ix_%(column_0_label)s`), `utc_now()`, `UTCDateTime`. `app/models/account_invite.py` — образец модуля «модель + константы + функции данных»: функции данных сессию не фиксируют, время передаётся параметром из маршрута.
- Маршруты (`app/api/accounts.py`, `app/api/sharing.py`) — тонкие. «Деловой» 422 (удаление владельца из участников) — `HTTPException(422, "<русское пояснение>")` после проверок доступа; в контракте такой 422 записан словарём с `anyOf` из `HTTPValidationError` и `ErrorResponse` (`VALIDATION_OR_OWNER_REMOVAL_RESPONSE`), потому что явная запись в `responses` заменяет стандартный 422. Ответы 204 — `status_code=204`, `response_class=Response`, возврат `Response(status_code=204)`.
- `app/api/router.py`: health → auth → accounts (`prefix="/accounts"`) → sharing (пути целиком) — маршруты операций подключаются последними.
- `app/schemas/accounts.py`: `AccountNameRequest` — `ConfigDict(str_strip_whitespace=True, extra="ignore")`, валидатор с помощниками `_is_control` / `_is_visible`; `AccountResponse`; `RootModel[list[…]]` для массивов. В проекте нет `from __future__ import annotations`.
- Контракт (`app/core/openapi.py`): `operationId` строит генератор из метода и пути (сегмент `{x}` → `ByX`, префикс `/api` отбрасывается, маршрут с несколькими методами отвергается); файл сериализуется детерминированно (`sort_keys=True`); команды `pnpm openapi:export` и `pnpm openapi:check`. Сейчас четырнадцать операций.
- База: движок приложения включает внешние ключи на каждом соединении. Миграции: `alembic/env.py` импортирует `app.models`, `render_item` для `UTCDateTime`, `render_as_batch`, `transactional_ddl`; ревизии `6d152799b612` (users), `fb07b37c0154` (accounts), `64e64c716a22` (account_invites, account_shares); хуки `alembic.ini` прогоняют новую ревизию через ruff.
- Тесты: файловая SQLite на сессию со схемой из миграций; фикстуры `client`, `api`, `make_settings`; помощники `tests/helpers.py` (`app_session`, `run_alembic`, `make_test_settings`, `rendered_log`, `sqlite_tables`), `tests/telegram.py` (`make_user`, `token_for`, `bearer_headers`, `rejected_requests`), `tests/accounts.py` (`make_account`, `NOT_FOUND_BODY`), `tests/sharing.py` (`make_member`). Тесты, зафиксированные на составе базы и контракта, обновляются вместе с кодом: `TABLES_AT_HEAD` и шаг 1 теста автогенерации в песочнице (`tests/test_migrations.py`), список таблиц (`tests/test_smoke.py`), список `operationId` и защищённых операций (`tests/test_openapi.py`), словарь `before` (`tests/test_app.py`).
- Корневой `README.md`: разделы API — «Аутентификация», «Счета», «Совместный доступ»; далее «Проверки».

**Проверенные факты о платформе** (Python 3.13.15, FastAPI 0.168.3, Starlette 1.11.1, pydantic 2.14.4, SQLAlchemy 2.1.10, Alembic 1.20.1, SQLite 3.53.1). Каждый факт получен запуском в окружении проекта: на заглушках маршрутов без базы и на копии `apps/api` во временном каталоге с явным временным `DATABASE_URL`; репозиторий и `apps/api/data` не изменялись.

- *`operationId`* (настоящий генератор `app/core/openapi.py` на заглушках шести маршрутов с параметрами пути): `GET /api/accounts/{account_id}/operations` → `getAccountsByAccountIdOperations`; `POST /api/accounts/{account_id}/operations` → `postAccountsByAccountIdOperations`; `GET /api/accounts/{account_id}/balances` → `getAccountsByAccountIdBalances`; `PATCH /api/operations/{operation_id}` → `patchOperationsByOperationId`; `DELETE /api/operations/{operation_id}` → `deleteOperationsByOperationId`; `POST /api/operations/{operation_id}/transition` → `postOperationsByOperationIdTransition`. Повторяющихся нет. Для двадцати заглушек в порядке подключения health → auth → accounts → sharing → operations `operation_ids(app.openapi())` перечисляет их в порядке регистрации; файл контракта (сортировка ключей) упорядочивает операции иначе — список защищённых в файле: `getAccounts`, `postAccounts`, `deleteAccountsByAccountId`, `patchAccountsByAccountId`, `getAccountsByAccountIdBalances`, `getAccountsByAccountIdInvites`, `postAccountsByAccountIdInvites`, `deleteAccountsByAccountIdInvitesByInviteId`, `getAccountsByAccountIdMembers`, `deleteAccountsByAccountIdMembersByUserId`, `getAccountsByAccountIdOperations`, `postAccountsByAccountIdOperations`, `postInvitesJoin`, `getMe`, `deleteOperationsByOperationId`, `patchOperationsByOperationId`, `postOperationsByOperationIdTransition`. Порядок методов внутри одного пути в `app.openapi()` зависит от устройства обработчика (у заглушек без параметров пути FastAPI выдаёт `delete` раньше `patch`); на файл контракта это не влияет — при расхождении тест следует фактическому выводу.
- *405 и заголовок `Allow`* (заглушки): на запрос с необъявленным методом ответ 405 называет в `Allow` только методы первого частично совпавшего маршрута: `/api/accounts/{account_id}/operations` (GET, POST) → `Allow: GET`; `/api/operations/{operation_id}` (PATCH, DELETE) → `Allow: PATCH`. У путей с одним методом заголовок полный: `/api/accounts/{account_id}/balances` → `GET`, `/api/operations/{operation_id}/transition` → `POST`.
- *Сумма-строка:* поле `str` с `pattern="^[0-9]{1,8}\\.[0-9]{2}$"` пропускает `"1234.56"`, `"0.01"`, `"99999999.99"`, `"01.00"`; число JSON, `null`, `true`, список — ошибка `string_type`; `"1234.5"`, `"1234"`, `"-5.00"`, `"+5.00"`, `"100000000.00"`, `"1.00\n"`, `" 1.00"`, `"1.000"`, `"1,00"`, `"1e2.00"`, `"NaN"`, `"0x10.00"` и строки с не-ASCII-цифрами — `string_pattern_mismatch`; якоря строгие (перевод строки в конце не проходит). `"0.00"` проходит шаблон — больше нуля проверяет отдельный валидатор (`value_error`).
- *Валидатор суммы и `None`:* общий валидатор `mode="after"`, вызванный для необязательного поля (`str | None`) со значением `None`, без проверки `value is None` падает (`AttributeError`) — тело изменения `{"amount": null}` даёт 500, а не 422; с `if value is None: return value` — 422.
- *Необязательные поля без `null` в схеме:* `Annotated[str, SkipJsonSchema[None]] = Field(default=None, pattern=…)` даёт в JSON-схеме необязательное поле без `null`; `{}` проходит, `{"amount": null}` отвергается самим типом поля — 422 `string_type` по `["body", "amount"]`, для перечислений — `literal_error` по расположению поля, — и валидатор поля с `None` не вызывается. `Annotated[str | None, SkipJsonSchema[None]]` оставляет в схеме `null`; `SkipJsonSchema[str] | None` убирает свойства из схемы. mypy проекта (строгий режим, без плагина pydantic) сверяет `default` с аннотацией поля и отвергает `= Field(default=None)` при такой аннотации; `= Field(default=cast("Any", None))` проходит. В контракт FastAPI пишет такие поля без `default`.
- *Дата:* `strict=True` в теле FastAPI непригоден — отвергает и `"2026-12-20"` (тело проверяется в Python-режиме, где строгая дата принимает только объект `date`). Мягкий режим без ограничений принимает `"2026-12-20 00:00:00"`, `"2026-12-20T00:00:00Z"` и число `86400`. Валидатор `mode="before"`, пропускающий только `None` и строку `[0-9]{4}-[0-9]{2}-[0-9]{2}`, плюс мягкий разбор даты: корректные даты проходят, `"2026-02-30"`, `"2026-13-01"` — 422 `date_from_datetime_parsing`, всё остальное — 422 `value_error` по `["body", "date"]`.
- *Имя поля `date`:* аннотация `date: date | None = Field(…)` в классе падает с `TypeError` — значение поля вычисляется и связывается раньше аннотации, и имя `date` уже занято полем. Нужно `import datetime` и `datetime.date | None`.
- *Частичное изменение:* `model_fields_set` и `model_dump(exclude_unset=True)` различают «поля нет в теле» и `null`; `{}` даёт пустой набор; при необязательном поле тип `str | None` пропускает `null` — отвергнуть его может только модельный валидатор (422 `value_error` по `["body"]`), а аннотация `SkipJsonSchema[None]` (факт «Необязательные поля без `null` в схеме») отвергает `null` самим типом поля.
- *Описание:* валидатор `mode="before"` с `strip()` работает до `max_length` — строка из 255 символов с пробелами по краям проходит, 256 символов — `string_too_long`; пустая после отбрасывания превращается в `None`; перевод строки и табуляция внутри — 422; пробельные управляющие символы по краям (U+000B, U+0085) отбрасываются как пробелы — то же правило, что у имён счетов; строка только из невидимых символов формата (U+200B) — 422.
- *Перечисления:* `Literal[…]` даёт в контракте `enum`; `?group=` — параметр `in: query`, `required: false`, схема `anyOf` из перечисления и `null`; `?group=done`, `?group=`, `?group=Purchased` — 422 `literal_error` по `["query", "group"]`; в теле `{"to": "candidate"}` — 422 `literal_error` по `["body", "to"]`.
- *Контракт схем:* `amount` → `{"type": "string", "pattern": …}`; `date` → `anyOf` из `{"type": "string", "format": "date"}` и `null`; `description` → `anyOf` из строки с `maxLength: 255` и `null`; ответ FastAPI с `amount` числом — ошибка сервера, то есть схема ответа страхует формат. `responses={422: {"model": …}}` заменяет стандартный 422 одной схемой — для двух форм нужен словарь с `anyOf`, как в `app/api/sharing.py`.
- *Тело не по правилам:* без заголовка `Content-Type` корректный JSON не разбирается (с токеном — 422 `model_attributes_type`, без токена — 401); с заголовком `application/json` и некорректным JSON — 422 `json_invalid`; `[]`, `null`, пустое тело — 422. Литерал `NaN` или `Infinity` в теле любого маршрута с телом — 500 (проверено на приложении проекта, `POST /api/auth/telegram`): обработчик ошибок валидации не может закодировать эхо ввода. Это существующее поведение всех маршрутов с телом, в это изменение не входит.
- *Автогенерация* (копия `apps/api` во временном каталоге, база доведена до `64e64c716a22`): по модели решения 2 выдаёт одну ревизию с `down_revision = "64e64c716a22"` — `op.create_table("operations", …)` с колонками в порядке модели, четырьмя `sa.CheckConstraint(…, name=op.f("ck_operations_…"))` (автогенерация воспроизводит проверочные ограничения новой таблицы), `sa.ForeignKeyConstraint(["account_id"], ["accounts.id"], name=op.f("fk_operations_account_id_accounts"), ondelete="CASCADE")`, `sa.ForeignKeyConstraint(["created_by"], ["users.id"], name=op.f("fk_operations_created_by_users"), ondelete="SET NULL")`, `sa.PrimaryKeyConstraint("id", name=op.f("pk_operations"))` и затем `batch_op.create_index(batch_op.f("ix_operations_account_id"), ["account_id", "date", "created_at"], unique=False)`; в `downgrade` — удаление индекса и таблицы. Два условия: безымянный индекс объявляется как `Index(None, "account_id", "date", "created_at")` — первый позиционный аргумент `Index` считается именем, и запись `Index("account_id", …)` порождает индекс с именем `account_id`; колонка группы должна называться не `group` — с колонкой `group` автогенерация выдаёт `CHECK (group IN (…))` без экранирования, и миграция падает (`near "group": syntax error`). После хуков (`ruff check --fix`, `ruff format`) файл чист. `upgrade head` даёт таблицы `account_invites`, `account_shares`, `accounts`, `alembic_version`, `operations`, `users`; `downgrade -1` снимает только `operations`; повторная автогенерация на доведённой до новой ревизии базе даёт пустые `upgrade` и `downgrade`.
- *Поведение на движке приложения* (временная база): порядок `date DESC NULLS LAST, created_at DESC, id DESC` даёт `[25-е, 22-е (создано позже), 22-е, 19-е, 18-е, без даты (создано позже), без даты]`; в SQLite `date DESC` и без `NULLS LAST` ставит пустые даты в конец. Дата хранится текстом `ГГГГ-ММ-ДД` и читается объектом `date`. Два `SUM(CASE …)` с `COALESCE(…, 0)` возвращают Python-`int`: для пустого счёта `(0, 0)`, для смешанных операций — точные суммы, в том числе с максимальной суммой. Условие видимости (`account_id IN (SELECT accounts.id WHERE visible_to)`) работает в `SELECT`, `UPDATE` и `DELETE`: запись постороннего не находит строк, запись участника возвращает через `RETURNING` объект операции с `updated_at` равным переданному моменту и прежним `created_at`; обновление с условием «текущая группа равна ожидаемой» при повторе даёт 0 строк, хотя операция остаётся видимой; удаление — 1, повторно — 0. Ограничения отвергают нулевую, отрицательную и слишком большую сумму, неизвестную группу (в том числе в другом регистре), неизвестный тип, купленную и запланированную операцию без даты, операцию без счёта. Удаление счёта одним `DELETE` снимает его операции; удаление пользователя-автора оставляет его операции в чужом счёте с пустым `created_by`.
- *Планы запросов* (`EXPLAIN QUERY PLAN`): список — `SEARCH operations USING INDEX ix_operations_account_id (account_id=?)` и временная сортировка только последнего ключа (`id`) — одинаково с явным `NULLS LAST` и без него; балансы — поиск по тому же индексу; запись с условием видимости — поиск по первичному ключу и подзапросы по `ix_accounts_owner_id` и `ix_account_shares_user_id`. Список и балансы с условием видимости в `WHERE` — тот же поиск по `ix_operations_account_id (account_id=?)` и те же подзапросы видимости: владельцу и участнику возвращаются данные счёта, постороннему — пустой список и `(0, 0)`.
- *Единица работы:* связей `relationship()` в проекте нет, поэтому пользователь и счёт, добавленные в одной фиксации, вставляются в порядке, при котором внешний ключ счёта нарушается (`FOREIGN KEY constraint failed`) — помощники тестов создают родителей отдельными фиксациями (существующие `make_user`, `make_account` так и делают).

**Границы.** Backend только: `apps/api`, `apps/api/openapi.json` и точечная вставка в корневой `README.md`. `apps/web` и корневые `package.json`, `pnpm-lock.yaml` сейчас правят параллельные изменения веб-клиента (сейчас — `account-sharing-fe`) — их не трогаем. `README.md` правится только вставкой (перечитать файл непосредственно перед правкой, никогда не перезаписывать целиком). Файлы `openspec/specs/*` напрямую не правятся. Рабочая база разработки `apps/api/data` не затрагивается ни одной командой.

## Goals / Non-Goals

**Goals:**

- Шесть тонких маршрутов, защищённых `CurrentUser`, с одной проверкой доступа для всех: маршруты счёта начинаются с `get_visible_account`, а чтение списка и балансов и все операторы маршрутов операции несут условие видимости в себе.
- Права «владелец и участники — полные, остальные — 404» держатся на единственном выражении видимости `visible_to`; удалённый участник теряет доступ к операциям без отдельной работы.
- Данные корректны на двух уровнях: схема запроса объясняет отказ понятным 422, база отвергает невозможные значения (сумма, тип, группа, дата) даже при гонке и прямом SQL.
- Суммы точные: в базе целые минорные единицы, в JSON строки с двумя знаками, балансы — целые суммы одним оператором.
- Успешная запись — один оператор с условием видимости, без окна между проверкой права и записью; переход — один оператор без предварительного чтения.
- Контракт полон с первого дня (шесть операций, коды 401/404/413/422 в двух формах, описания полей и шаблоны сумм), детерминирован и переэкспортирован; прежние `operationId` не меняются.
- Существующие тесты остаются осмысленными: зафиксированные на составе базы и контракта обновляются вместе с кодом, а не удаляются.

**Non-Goals (уровня дизайна):**

- Слой сервисов или репозиториев; ORM-связи (`relationship`); пагинация, поиск и полнотекстовая фильтрация; составные индексы под фильтр по группе; ограничение числа операций; история изменений и аудит; хранение валюты; часовой пояс семейства; фоновый пересчёт итогов; кэш балансов.

## Decisions

### 1. Раскладка модулей

| Файл | Ответственность |
| --- | --- |
| `app/models/operation.py` (новый) | `OperationType`, `OperationGroup`, `DATED_GROUPS`, `MAX_AMOUNT_MINOR`, `MAX_DESCRIPTION_LENGTH`; `amount_minor`, `format_amount`; `local_today`; модель `Operation`; условие `in_visible_account(user_id)`; доступ к данным: `list_operations`, `account_balances`, `find_visible_operation`, `update_visible_operation`, `transition_operation`, `delete_visible_operation` |
| `app/schemas/text.py` (новый) | `has_control_character`, `has_visible_character` — общее правило текста; `app/schemas/accounts.py` импортирует их вместо двух локальных помощников (правило имён счетов не меняется) |
| `app/schemas/operations.py` (новый) | `OperationCreateRequest`, `OperationUpdateRequest`, `OperationTransitionRequest`, `OperationResponse`, `OperationListResponse`, `AccountBalancesResponse` |
| `app/api/operations.py` (новый) | шесть маршрутов, `operation_response`, описания и тексты 404/422 |
| `app/api/router.py`, `app/models/__init__.py` | подключение маршрутизатора после совместного доступа; импорт `Operation` — по нему автогенерация и миграции видят таблицу |
| `alembic/versions/<ревизия>_create_operations.py` | ревизия: таблица, ограничения, индекс |
| `apps/api/openapi.json`, `README.md` | переэкспорт контракта; подраздел «Операции и балансы» |
| `tests/operations.py`, `tests/test_operation_model.py`, `tests/test_operations.py`, `tests/test_balances.py` | помощники и тесты |

Зависимости идут в одну сторону: `models/operation.py` импортирует `models/account.py` (`Account`, `visible_to`), тот — `models/user.py`; `schemas/operations.py` импортирует константы модели; `api/operations.py` импортирует и модель, и схемы, и `deps.py`. Обратных импортов нет.

Балансы живут в тех же модулях, что операции: один маршрут и одна функция данных читают таблицу операций — отдельный модуль ради одной функции дробил бы правило «модель и её данные — в одном модуле». Разделение на две способности (`operations`, `account-balances`) — уровень спецификации, не кода.

Альтернатива — правило текста продублировать в новом модуле схем: два места, где решается, что такое «управляющий символ», разошлись бы при правке одного. Альтернатива — импортировать приватных помощников из `app.schemas.accounts`: импорт имён с подчёркиванием через модули скрыл бы общность правила.

### 2. Таблица `operations`

```python
class Operation(Base):
    __tablename__ = "operations"
    __table_args__ = (
        CheckConstraint(f"0 < amount_minor AND amount_minor <= {MAX_AMOUNT_MINOR}", name="amount"),
        CheckConstraint("type IN ('income', 'expense')", name="type"),
        CheckConstraint("op_group IN ('purchased', 'planned', 'candidate')", name="op_group"),
        CheckConstraint("date IS NOT NULL OR op_group = 'candidate'", name="date"),
        Index(None, "account_id", "date", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"))
    amount_minor: Mapped[int] = mapped_column(Integer)
    type: Mapped[str] = mapped_column(String(7))
    description: Mapped[str | None] = mapped_column(String(MAX_DESCRIPTION_LENGTH))
    date: Mapped[datetime.date | None] = mapped_column(Date)
    op_group: Mapped[str] = mapped_column(String(9))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now)
```

- **Колонка группы — `op_group`; в JSON поле называется `group`.** `group` — зарезервированное слово SQL: SQLAlchemy экранирует имя колонки в DDL, но не внутри текста проверочного ограничения, и миграция с колонкой `group` неприменима (проверено); кроме того, каждое ручное SQL-выражение — в тестах, диагностике, будущих миграциях — требовало бы кавычек. Одно явное соответствие в схеме (`group` ↔ `op_group`) дешевле, чем вечное экранирование. Ширина — по самому длинному значению (`candidate`, 9); `type` — 7 (`expense`).
- **Перечисления — строки с проверочным ограничением.** Проверочное ограничение — единственный арбитр на уровне базы: прямой SQL и гонки не могут записать неизвестную группу или нулевую сумму. Имена — по соглашению `Base`: `ck_operations_type`, `ck_operations_op_group`, `ck_operations_amount`, `ck_operations_date`. Ограничение даты делает правило «только кандидат может быть без даты» структурным: два одновременных изменения, каждое из которых по отдельности законно (одно убирает дату, другое ставит группу «Запланировано»), не могут оставить запланированную операцию без даты — вторая запись отвергается базой.
- **`amount_minor` — целое.** Копейки хранятся точно; JSON — строки (решение 3). Предел `99 999 999.99` (`MAX_AMOUNT_MINOR = 9_999_999_999`): семейному бюджету с избытком хватает, а сумма любого числа операций остаётся в 64-битном целом SQLite (`SUM` переполнился бы только после 9 × 10⁸ операций максимального размера).
- **`account_id` → `accounts.id ON DELETE CASCADE`** — правило дизайна `accounts-be` для дочерних таблиц счетов: удаление счёта одним оператором снимает и операции.
- **`created_by` → `users.id ON DELETE SET NULL`, допускает `NULL`.** Автор — служебная информация («кто внёс»), в ответы не входит. Каскад здесь отвергнут: удаление пользователя-участника стирало бы внесённые им расходы из чужого семейного счёта. `RESTRICT` (умолчание SQLite) отвергнут: он блокировал бы удаление пользователя, пока существуют его операции. Удаление владельца по-прежнему снимает его счета, а с ними — все операции этих счетов (каскад по `account_id`).
- **Индекс `ix_operations_account_id (account_id, date, created_at)`** обслуживает список (фильтр по счёту и порядок по дате и времени создания) и балансы (фильтр по счёту); первый столбец нужен и каскаду при удалении счёта. Индекса под `created_by` нет: удаления пользователей в API нет, а поиск по автору не выполняется.
- Метки времени — как у счетов: обе задаёт Python (`utc_now`), `updated_at` меняют функции записи явным значением.

Альтернативы. (а) Колонка `group` — отвергнута выше. (б) Тип `Enum` SQLAlchemy без собственного типа СУБД: тоже строка с проверочным ограничением, но имя ограничения составляется из внутреннего имени типа, а не по читаемому соглашению `Base`, и ширина строки зависит от наибольшего значения неявно — явные строки с именованными ограничениями прозрачнее и полностью контролируются. (в) Целые коды групп — нечитаемы в базе и журнале. (г) Без проверочных ограничений (как у счетов, где предел длины держит схема запроса): правило даты тогда не защищено от гонки, а прямой SQL — от невозможных значений; ограничение даты — единственное, что закрывает гонку двух изменений. (д) Сумма типом `Numeric`/вещественным: SQLite хранит `NUMERIC` как целое или вещественное в зависимости от значения — точность не гарантирована; целое минорными единицами — единственный точный вариант. (е) Верхняя граница 10¹⁰ выбрана, чтобы держать и сумму, и баланс в 64-битном целом при любом числе операций.

### 3. Суммы в JSON

- Ввод: `amount: str = Field(pattern=AMOUNT_PATTERN)`, `AMOUNT_PATTERN = r"^[0-9]{1,8}\.[0-9]{2}$"`, и валидатор «больше нуля». Число JSON не проходит уже тип поля (`string_type`), строка иного вида — шаблон (`string_pattern_mismatch`), `"0.00"` — валидатор (`value_error`): всё — стандартный 422-список по `["body", "amount"]`. Ведущие нули допускаются: клиенту не нужно нормализовать ввод, сервер отвечает канонической строкой без ведущих нулей. Валидатор «больше нуля» один для обеих схем и начинается с `if value is None: return value`: валидатор необязательного поля вызывается и с `None`, и без этой строки тело изменения `{"amount": null}` даёт 500, а не 422 (проверено).
- Хранение и расчёт: `amount_minor(text) -> int` (`целая × 100 + дробная`), все арифметические действия — над `int`.
- Вывод: `format_amount(minor) -> str` — знак, целая часть, точка, две цифры дробной части (`123456 → "1234.56"`, `-5 → "-0.05"`, `0 → "0.00"`). Поля ответов — `str` с тем же шаблоном (`amount`) или `BALANCE_PATTERN = r"^-?[0-9]+\.[0-9]{2}$"` (`balance`, `projected_balance`): FastAPI проверяет ответ по схеме, и число вместо строки стало бы ошибкой сервера, а не неверным контрактом.
- Шаблон попадает в контракт и дальше — в документацию сгенерированного клиента; клиент показывает сумму как есть.

Альтернативы. Число JSON (`1234.56`): двоичное вещественное не представляет `0.10` точно, JavaScript форматирует большие и малые числа экспонентой, а границы (`"99999999.99"`) пришлось бы проверять отдельно. Десятичный тип pydantic: принимает числа, `"+1.00"`, `"1E2"`, пробелы по краям — то есть не задаёт формат, а молча нормализует. Целые копейки в JSON (`123456`): клиент дважды преобразует и легко ошибается знаком разделения. Строка со свободным числом знаков: требовала бы округления и допускала бы `"1.005"`.

### 4. Даты и «сегодня»

- Ввод: `date: datetime.date | None` и валидатор `mode="before"`, пропускающий только `None` и строку `ГГГГ-ММ-ДД` из ASCII-цифр; саму дату (в том числе её существование) разбирает штатный разбор даты pydantic. Без валидатора средство валидации принимает дату со временем и часть чисел (проверено); `strict=True` непригоден (проверено).
- Правило: `DATED_GROUPS = ("purchased", "planned")` требуют дату. При создании оно проверяется в самой схеме тела (`model_validator` после проверки полей) — правило выводится из одного запроса, ответ — стандартный 422-список по `["body"]`, как у правил имени. При изменении правило зависит от хранимой операции, поэтому проверяется в обработчике после поиска операции и отвечает 422 с пояснением строкой — как удаление владельца из участников в `account-sharing-be`.
- «Сегодня» — `local_today() -> datetime.date` (`datetime.datetime.now().date()`): календарная дата в локальной зоне сервера. Вычисляется в маршруте один раз и передаётся в функцию данных параметром `today` — как `now` в маршрутах приглашений. Допущение: сервер один и работает в зоне семьи (домашний запуск); при запуске в UTC дата может отстоять от даты семьи на сутки вокруг полуночи — только для кандидатов без даты в момент перехода. Настройка часового пояса не вводится: для неё нужны поле настроек, переменная окружения, строка README и правки тестов настроек, а польза не доказана; если понадобится — добавляется без изменения контракта.
- `date` в ответах — строка `ГГГГ-ММ-ДД` или `null`; в базе — текст `ГГГГ-ММ-ДД` (тип `Date`), который сортируется лексикографически как дата.

Альтернатива «сегодня = дата по UTC» отвергнута: для семьи в зоне восточнее UTC (российские зоны) вечерние переходы получали бы вчерашнюю дату. Альтернатива «дата обязательна всегда» противоречит брифу (§6: для кандидата дата необязательна).

### 5. Схемы запроса и ответа (`app/schemas/operations.py`)

Описания полей попадают в контракт и в документацию сгенерированного клиента, поэтому смысл поля записан в самом поле.

| Схема | Поля | Правила |
| --- | --- | --- |
| `OperationCreateRequest` | `amount: str`, `type: OperationType`, `description: str \| None = None`, `date: datetime.date \| None = None`, `group: OperationGroup` | `extra="ignore"` явно; сумма — решение 3, дата — решение 4, описание — ниже; модельный валидатор «датированным группам нужна дата» |
| `OperationUpdateRequest` | `amount`, `type`, `group` — `Annotated[<тип>, SkipJsonSchema[None]]` с умолчанием `None`; `description`, `date` — как при создании | те же валидаторы полей; `null` для `amount`, `type`, `group` отвергается типом поля (422 по расположению поля), в схеме эти поля не допускают `null`; «поля нет» и `null` для `description` и `date` различаются по `model_fields_set` |
| `OperationTransitionRequest` | `to: Literal["planned", "purchased"]` | `extra="ignore"` явно; иная цель — стандартный 422 по `["body", "to"]` |
| `OperationResponse` | `id: UUID`, `amount: str`, `type`, `description: str \| None`, `date: datetime.date \| None`, `group: OperationGroup`, `created_at: datetime` | все семь полей обязательные — сервер всегда возвращает каждое, — а `description` и `date` допускают `null`; `amount` — с шаблоном суммы |
| `OperationListResponse(RootModel[list[OperationResponse]])` | — | «Операции счёта: по убыванию даты, без даты — в конце.» |
| `AccountBalancesResponse` | `balance: str`, `projected_balance: str` | оба обязательные, с `BALANCE_PATTERN` |

- **Описание:** `description: str | None = Field(default=None, max_length=MAX_DESCRIPTION_LENGTH)` и валидатор `mode="before"`: `strip()`, пустая строка → `None`, управляющий символ (категория Unicode `Cc`) → отказ, ни одного видимого символа → отказ. То же правило, что у имени счёта, с двумя отличаниями, следующими из необязательности: пустое описание — это «без описания» (`null`), а не ошибка; предел длины считается после отбрасывания пробелов, потому что отбрасывание выполняется до проверки длины. Перевод строки внутри описания отвергается — описание однострочное, как и имя.
- **`group` при создании обязателен:** значения по умолчанию нет — явно переданная группа не даёт клиенту молча создать операцию не в той группе. `account_id` в теле нет (счёт задаётся путём), `created_by` и метки назначает сервер; посторонние поля отбрасываются (`extra="ignore"`), подменить их через тело нельзя.
- **В ответе нет `account_id`, `created_by` и `updated_at`:** операция всегда читается в контексте своего счёта, автор — служебная информация, метка изменения не нужна клиенту (как `updated_at` счёта).
- **Три необязательных поля изменения не допускают `null` ни в схеме, ни при проверке.** Аннотация `Annotated[str, SkipJsonSchema[None]]` (и так же для двух перечислений) убирает `null` из JSON-схемы поля, оставляя поле необязательным: с `str | None` контракт объявлял бы `amount?: string | null`, хотя сервер отвечает 422. При такой аннотации `null` отвергает сам тип поля — до валидаторов, поэтому отдельный модельный валидатор для `null` не нужен. Умолчание записывается как `Field(default=cast("Any", None), …)`: mypy сверяет `default` с аннотацией поля, не зная о `SkipJsonSchema[None]`, и с литералом `None` строгий `mypy .` (без плагина pydantic) падает.
- Общие валидаторы полей (сумма, дата, описание) — аннотированные функции уровня модуля, подключаемые в обеих схемах через `field_validator`; валидатор суммы возвращает `None` без изменений (решение 3).

Альтернатива — одна схема с необязательными полями для создания и изменения: создание принимало бы тело без суммы и группы. Альтернатива — `str_strip_whitespace=True` на уровне модели, как у `AccountNameRequest`: тогда пробелы отбрасывались бы и у суммы (`" 1.00 "` прошло бы), а сумма должна быть строгой. Альтернатива — отвергать пустое описание: вынуждала бы клиент превращать пустое поле в `null` и делала `{"description": ""}` ошибкой.

### 6. Маршруты (`app/api/operations.py`) и порядок регистрации

Один `APIRouter` без префикса, пути записаны целиком относительно `/api`; `api_router.include_router(router)` — после совместного доступа. Порядок регистрации задаёт порядок `operationId` в `app.openapi()`.

| № | Функция | Маршрут | `summary` | Успех | `responses` |
| --- | --- | --- | --- | --- | --- |
| 1 | `get_operations` | `GET /accounts/{account_id}/operations` | «Операции счёта» | 200, `OperationListResponse` | 401, 404, 422 |
| 2 | `post_operation` | `POST /accounts/{account_id}/operations` | «Создание операции» | 201, `OperationResponse` | 401, 404, 413, 422 |
| 3 | `get_balances` | `GET /accounts/{account_id}/balances` | «Баланс и прогноз счёта» | 200, `AccountBalancesResponse` | 401, 404, 422 |
| 4 | `patch_operation` | `PATCH /operations/{operation_id}` | «Изменение операции» | 200, `OperationResponse` | 401, 404, 413, 422 в двух формах |
| 5 | `delete_operation` | `DELETE /operations/{operation_id}` | «Удаление операции» | 204, `Response` | 401, 404, 422 |
| 6 | `post_transition` | `POST /operations/{operation_id}/transition` | «Переход между группами» | 200, `OperationResponse` | 401, 404, 413, 422 в двух формах |

- Параметр фильтра: `group: OperationGroup | None = Query(default=None, description=…)` — необязательный параметр запроса.
- 404 маршрутов счёта описывает `ACCOUNT_NOT_FOUND_RESPONSE` из `deps.py`; маршрутов операции — новый `OPERATION_NOT_FOUND_RESPONSE` («Операция не существует или недоступен пользователю»).
- Ответы 204 — как у удаления счёта и участника.
- Столкновений маршрутов нет: `/api/accounts/{account_id}/operations` и `/api/accounts/{account_id}/balances` отличаются последним сегментом от `/invites…` и `/members…`; `GET /api/accounts/{account_id}` не существует.
- **Методы одного пути:** там, где путь существует в одном методе (`balances`, `transition`), он и объявлен одним маршрутом, и заголовок `Allow` ответа 405 полон. Два пути существуют в двух методах (список и создание; изменение и удаление). Объединить их в один маршрут нельзя: генератор `operationId` отвергает маршрут с несколькими методами, а один обработчик для разных тел и кодов успеха в OpenAPI невыразим. Поэтому их `Allow` неполный (`GET` без `POST`, `PATCH` без `DELETE`) — известное свойство маршрутизатора (то же у `/invites`), на сгенерированный клиент не влияет: клиент вызывает только объявленные операции контракта.

### 7. Доступ и запись одним оператором

- Маршруты с `{account_id}` (список, создание, балансы) начинаются с `account = await get_visible_account(session, account_id=account_id, user_id=user.id)` — единственная проверка: владелец и участники проходят, посторонние и несуществующий счёт получают один и тот же 404. Это и есть «видимый счёт или 404» из обзора `accounts-be` — повторять поиск в каждом вложенном маршруте не нужно. Чтение данных после неё — `list_operations` и `account_balances` — дополнительно несёт то же условие видимости `in_visible_account(user_id)` в `WHERE`: если доступ отозван между проверкой и чтением, ответ — пустой список или нули, а не данные счёта. Создание после проверки выполняет обычный `INSERT` — окно принято и записано в «Risks».
- Маршруты с `{operation_id}` (изменение, удаление, переход) не знают счёт из пути. Их условие доступа — `in_visible_account(user_id)` = `Operation.account_id.in_(select(Account.id).where(visible_to(user_id)))`: подзапрос на единственном выражении видимости. Условие входит в **каждый** оператор к операции: в `SELECT` чтения и в `WHERE` записи. Удалённый участник и посторонний не находят операцию ни чтением, ни записью; несуществующая и недоступная операция неразличимы (0 строк → 404).
- Успешная запись — один оператор с условием видимости, как `rename_owned_account` и `delete_owned_account`: право проверяется самой записью, окна «прочитал — проверил — записал» нет. Если доступ отозван между чтением ради правила и записью, запись не находит строк и маршрут отвечает 404.
- Шаги маршрутов (каждый вызывает функции данных, сессию не фиксирует — фиксирует маршрут, один раз):
  - **Список:** `get_visible_account` → `list_operations(…, account_id=account.id, user_id=user.id, group=group)` → тела элементов.
  - **Создание:** `get_visible_account` → `Operation(…, created_by=user.id)` → `session.add` → `commit` → тело (после фиксации у объекта заполнены `id` и `created_at`, повторное чтение не нужно).
  - **Изменение:** `find_visible_operation`; `None` → 404; если в теле нет полей — тело прочтанной операции без записи; правило даты (решение 9); `update_visible_operation(…, values, now)` — один оператор `UPDATE … WHERE id = ? AND <видимый счёт> RETURNING`; `None` → 404 (гонка с отзывом доступа); `commit`; тело из `RETURNING`.
  - **Удаление:** `delete_visible_operation` — `DELETE … WHERE id = ? AND <видимый счёт>`; 0 строк → 404, иначе `commit` и 204.
  - **Переход:** `transition_operation` — один условный оператор (решение 8); 0 строк — одно чтение `find_visible_operation` различает 404 и 422; `commit`; тело из `RETURNING`.
  - **Балансы:** `get_visible_account` → `account_balances(…, account_id=account.id, user_id=user.id)` → две строки `format_amount`.

Таблица решений по статусам (тела — решение 11):

| Маршрут | 401 | 404 | 422 |
| --- | --- | --- | --- |
| `GET /api/accounts/{account_id}/operations` | без токена | счёт недоступен или не существует | `account_id` не UUID; `group` недопустим |
| `POST /api/accounts/{account_id}/operations` | без токена | счёт недоступен или не существует | тело; датированная группа без даты |
| `GET /api/accounts/{account_id}/balances` | без токена | счёт недоступен или не существует | `account_id` не UUID |
| `PATCH /api/operations/{operation_id}` | без токена | операция недоступна или не существует | тело; правило даты |
| `DELETE /api/operations/{operation_id}` | без токена | операция недоступна, не существует или уже удалена | `operation_id` не UUID |
| `POST /api/operations/{operation_id}/transition` | без токена | операция недоступна или не существует | тело (`to`); недопустимый переход |

Участник не получает на этих маршрутах ни 403, ни особого ответа: правило продукта — полный доступ.

Альтернатива — проверять доступ зависимостью FastAPI (`Depends(get_visible_account)`): зависимость выполняется раньше проверки тела, и `PATCH` постороннего с неверным телом отвечал бы 404 вместо 422 (проверенный факт дизайна `account-sharing-be`). Альтернатива — прочитать операцию, затем отдельным запросом проверить видимость счёта, затем записать без условия: три обращения и окно между проверкой и записью. Альтернатива — передавать `account_id` в пути маршрутов операции (`/accounts/{account_id}/operations/{operation_id}`): длиннее путь, а проверка «операция принадлежит этому счёту» всё равно нужна; краткий путь `/operations/{operation_id}` задан брифом.

### 8. Переходы между группами

- Тело `{"to": "planned" | "purchased"}`; ожидаемая текущая группа определяется целью — `{"planned": "candidate", "purchased": "planned"}`: в запланированные переходят только кандидаты, в купленные — только запланированные.
- Успешный переход — **один оператор без предварительного чтения**: `UPDATE operations SET op_group = :to, date = COALESCE(date, :today), updated_at = :now WHERE id = :id AND op_group = :expected AND <видимый счёт> RETURNING …`. Условие текущей группы делает переход атомарным относительно своего предусловия: повторный или конфликтующий запрос не находит строк. `COALESCE(date, :today)` исполняет правило «кандидату без даты ставится сегодняшняя»; для запланированной операции дата никогда не пуста (правило и ограничение `ck_operations_date`), поэтому `COALESCE` ничего не меняет — дата сохраняется.
- 0 строк — маршрут одним чтением `find_visible_operation` различает исходы: операция не видна — 404; видна, но переход недопустим (уже выполнен, иная группа, «назад») — 422 с пояснением. На пути успеха чтения нет, на пути отказа — ровно одно.
- Обратные переходы («Куплено» → «Запланировано», любая группа → «Кандидат») маршрутом не выполняются — группа меняется обычным изменением, где правило даты проверяется явно. Так одна кнопка не может молча откатить состояние, а в редактировании пользователь видит все поля.

Альтернатива — прочитать операцию, проверить допустимость, записать: окно между проверкой и записью, где повторный щелчок выполнял бы переход повторно. Альтернатива — три отдельных маршрута или `PUT …/group`: больше маршрутов при той же семантике; путь и тело заданы брифом. Альтернатива — разрешить обратные переходы тем же маршрутом: противоречит брифу (переходы «только вперёд»).

### 9. Изменение операции и правило даты

- Тело перечисляет только изменяемые поля; «поля нет» (поле не меняется) и `null` (очистить) различаются по `model_fields_set` — для `description` и `date`; `null` в трёх остальных полях отвергается типом поля (решение 5). `values` для оператора: `amount` → `amount_minor`, `group` → `op_group`, остальные — прямо.
- Правило даты: эффективная группа и эффективная дата берутся из тела, если поле в нём есть, иначе из хранимой операции; если эффективная группа датирована, а эффективная дата пуста — 422 с пояснением, до записи. Отсюда чтение перед записью (решение 7); ограничение `ck_operations_date` страхует это правило от гонки двух изменений.
- Пустое тело (`{}`) — законный `PATCH` «ничего не менять»: 200 с текущей операцией, без оператора записи и без смены метки изменения. Альтернатива — 422 на пустое тело: дружелюбнее к ошибкам клиента, но противоречит смыслу `PATCH` и не защищает данных.
- Смена группы редактированием разрешена в любую сторону, включая «назад»: «редактируются все поля, включая группу» — бриф §6; на форме пользователь видит дату и группу вместе.

### 10. Балансы

Один оператор, два столбца, целые суммы:

```sql
SELECT COALESCE(SUM(CASE WHEN op_group = 'purchased' THEN <signed> END), 0),
       COALESCE(SUM(CASE WHEN op_group IN ('purchased', 'planned') THEN <signed> END), 0)
FROM operations WHERE account_id = :account_id AND <видимый счёт>
-- <signed> = CASE WHEN type = 'income' THEN amount_minor ELSE -amount_minor END
```

- Кандидаты дают `NULL` в обоих `SUM` и не учитываются; `COALESCE` превращает пустой счёт в `0`. SQLAlchemy: `func.coalesce(func.sum(case(…)), 0)`; тип результата — Python-`int` (проверено), округления нет.
- Условие `<видимый счёт>` — то же, что у маршрутов операции (`in_visible_account(user_id)`): удалённый в момент чтения участник получает нули, а не итоги счёта. План запроса не меняется — поиск по `ix_operations_account_id`.
- Вывод: `format_amount` для обоих значений — строки с двумя знаками, отрицательные со знаком `-`.
- Итоги не хранятся: читаются при каждом запросе по текущему состоянию — после любого изменения, удаления и перехода ответ отражает новое состояние без отдельной работы. Для семейного масштаба (тысячи операций на счёт) один индексированный проход дешевле и надёжнее поддерживаемого поля итога.

Альтернатива — хранить `balance` в таблице счёта и пересчитывать при записи: дополнительное состояние, которое нужно обновлять в каждой точке записи, и риск расхождения при прямом SQL. Альтернатива — вычислять в Python: те же данные читались бы целиком в приложение; SQL-суммы по целым точны и не требуют передачи строк.

### 11. Ошибки и порядок проверок

| Ситуация | Код | Тело | Где создаётся |
| --- | --- | --- | --- |
| Нет или недействительный токен доступа | 401 | `{"detail": "Недействительный или просроченный токен"}` + `WWW-Authenticate: Bearer` | `unauthorized()` (без изменений) |
| Тело больше 64 КиБ | 413 | `{"detail": "Тело запроса превышает 64 КиБ"}` | middleware (без изменений) |
| Идентификатор в пути не UUID; тело не проходит схему; `?group=` недопустим; некорректный JSON | 422 | `{"detail": [...]}` — стандартный список | FastAPI |
| Создание: датированная группа без даты | 422 | `{"detail": [...]}` с `value_error` по `["body"]` | схема тела (`model_validator`) |
| Счёт не существует или недоступен | 404 | `{"detail": "Not Found"}` | `get_visible_account` из `deps.py` |
| Операция не существует или недоступна | 404 | `{"detail": "Not Found"}` | `HTTPException(404, NOT_FOUND_DETAIL)` в `app/api/operations.py` |
| Изменение оставляет датированную группу без даты | 422 | `{"detail": "Операциям в группах «Куплено» и «Запланировано» нужна дата"}` | `app/api/operations.py` |
| Переход недопустим | 422 | `{"detail": "Переход возможен только из «Кандидат» в «Запланировано» и из «Запланировано» в «Куплено»"}` | `app/api/operations.py` |
| Ошибка базы | 500 | `{"detail": "Internal Server Error"}` | общий обработчик (без изменений) |

- Порядок — единый для шести маршрутов: 413 (лимит тела) → 422 (некорректный JSON с заголовком `Content-Type: application/json`) → 401 → 422 (путь и тело) → 404 (видимость) → 422 (правило операции). Проверки доступа — функции внутри обработчика, поэтому идут после всех 422 схемы.
- «Деловые» 422 несут русские пояснения: по одному коду клиент не отличит причину, а тексты безопасны — не раскрывают чужих данных.
- 422 изменения и перехода бывает двух форм — стандартный список и строка проекта. OpenAPI допускает один ответ на код, поэтому обе операции объявляют 422 словарём с `anyOf` из `HTTPValidationError` и `ErrorResponse` — та же запись, что у удаления участника; сгенерированный клиент получает честный тип объединения. У списка, создания, балансов и удаления 422 бывает только от валидации и остаётся стандартным.
- 404 для недоступной и несуществующей операции совпадают по статусу, телу и `Content-Type`: по ответу нельзя узнать, существует ли операция или счёт.

### 12. Контракт

- Шесть новых операций с `operationId` из проверенных фактов; новые компоненты — `AccountBalancesResponse`, `OperationCreateRequest`, `OperationListResponse`, `OperationResponse`, `OperationTransitionRequest`, `OperationUpdateRequest`. Прежние четырнадцать операций, схемы и схема безопасности не меняются.
- Ожидаемый список `operationId` в порядке регистрации (тест `test_all_operation_ids_are_unique`): четырнадцать прежних — `getHealth`, `postAuthTelegram`, `postAuthDev`, `getMe`, `getAccounts`, `postAccounts`, `patchAccountsByAccountId`, `deleteAccountsByAccountId`, `postAccountsByAccountIdInvites`, `getAccountsByAccountIdInvites`, `deleteAccountsByAccountIdInvitesByInviteId`, `getAccountsByAccountIdMembers`, `deleteAccountsByAccountIdMembersByUserId`, `postInvitesJoin` — затем `getAccountsByAccountIdOperations`, `postAccountsByAccountIdOperations`, `getAccountsByAccountIdBalances`, `patchOperationsByOperationId`, `deleteOperationsByOperationId`, `postOperationsByOperationIdTransition`.
- Ожидаемый список защищённых операций в порядке отсортированного файла (тест `test_security_scheme_is_declared_once_and_only_for_protected_routes`) — семнадцать из проверенных фактов: новые имена вставляются между `deleteAccountsByAccountIdMembersByUserId` и `postInvitesJoin` (`getAccountsByAccountIdOperations`, `postAccountsByAccountIdOperations`), между `deleteAccountsByAccountId` и `getAccountsByAccountIdInvites` (`getAccountsByAccountIdBalances`) и в конец (`deleteOperationsByOperationId`, `patchOperationsByOperationId`, `postOperationsByOperationIdTransition`).
- Точечные изменения тестов контракта: словарь `before` в `tests/test_app.py` пополняется шестью парами «путь, метод → operationId»; в `tests/test_openapi.py` — список из двадцати идентификаторов, список из семнадцати защищённых и одна таблица новых операций с двумя тестами (схемы и коды; обе формы 422).
- Переэкспорт (`pnpm openapi:export`) выполняется после каждого изменения маршрутов и схем; `pnpm openapi:check` — зелёный. Чужой контракт не перезаписывается: перед первым экспортом убедиться, что `pnpm openapi:check` зелёный на исходном состоянии.

### 13. Миграция

- Автогенерация на временной файловой базе, доведённой до текущей `head` (`64e64c716a22`), с **явно заданным** `DATABASE_URL`: `alembic revision --autogenerate -m "create operations"`. Ожидаемое содержимое — в проверенных фактах: одна таблица, четыре проверочных ограничения, два внешних ключа с `CASCADE` и `SET NULL`, составной индекс. Docstring ревизии переписывается по-русски (назначение таблицы, группы, правило даты, каскады), код остаётся сгенерированным.
- После генерации: `upgrade head` на той же временной базе, `downgrade -1` и повторный `upgrade`; повторная автогенерация в песочнице (тест `test_autogeneration_on_migrated_database_produces_empty_revision`) даёт пустую ревизию — расхождений модели и миграции нет, в том числе по проверочным ограничениям.
- Откат `alembic downgrade -1` **удаляет все операции** — данные учёта теряются безвозвратно; в README и отчёте реализации это сказано прямо.
- Существующая база разработки до миграции: маршруты операций и балансов отвечают 500 (`no such table: operations`); счета, приглашения и участники работают как прежде.

### 14. Стратегия тестов (лёгкая, по директиве §5)

Один сосредоточенный тест на требование: счастливый путь и главный путь отказа; без матриц, без соответствия «имя теста = имя сценария». Все тесты — на схеме из миграций через движок приложения; время не подменяется, метки задаются помощниками при вставке.

- **Помощники (`tests/operations.py`):** построители адресов `operations_path(account_id)`, `operation_path(operation_id)`, `transition_path(operation_id)`, `balances_path(account_id)`; `make_operation(app, *, account_id, op_group, type="expense", amount_minor=100, date=<дата по умолчанию>, description=None, created_by=None, created_at=None) -> uuid.UUID` — строка напрямую в базе отдельной фиксацией (родители — счёт и пользователь — созданы раньше, как `make_account`). Пользователи, счета и участие — существующими `make_user`, `make_account`, `make_member`.
- **Без HTTP (`tests/test_operation_model.py`, четыре теста):** функции суммы (`amount_minor` ↔ `format_amount`, включая отрицательные и границы); порядок и фильтр списка (`list_operations` с датами и без, разными `created_at`); запись и чтение с условием видимости (посторонний: `list_operations` → `[]`, `account_balances` → `(0, 0)`, `find_visible_operation` → `None`, запись → `None`/0; участник — успех; повторный переход с устаревшей ожидаемой группой — 0 строк при видимой операции); ограничения и каскады (нулевая сумма и неизвестная группа отвергаются базой, удаление счёта снимает операции, удаление автора оставляет их с пустым `created_by`).
- **Через HTTP (`tests/test_operations.py`, восемнадцать тестов):** по одному на требования «Маршруты операций требуют токен» (пять операций без заголовка и один отвергнутый токен — 401 как у `/api/me`; отклонённые запросы ничего не меняют), «Порядок проверок» (токен раньше данных; тело раньше поиска; видимость раньше правила; некорректный JSON независимо от токена; тело больше лимита), «Операции доступны владельцу и участникам» (два теста: участник проходит все пять маршрутов; посторонний и несуществующие идентификаторы — одинаковые 404), «Список» (пустой массив, точный состав полей, порядок), «Фильтр», «Создание» (201, поля, принадлежность одному счёту, автор в базе, посторонние поля отброшены), «Сумма» (включая канонический ответ на `"01.00"`), «Тип и группа», «Дата», «Дата обязательна для „Куплено“ и „Запланировано“», «Описание», «Изменение» (изменение двух полей, очистка `null`, смена группы, пустое тело, `null` для обязательного поля — 422 по расположению поля), «Правило даты при изменении», «Удаление», «Переходы», «Идентификаторы в пути», «Метки времени».
- **Балансы (`tests/test_balances.py`, три теста):** пустой счёт, смешанные операции с кандидатом, после перехода; доступ (участник видит то же, посторонний и несуществующий счёт — одинаковые 404, не-UUID — 422); без токена — 401.
- **Отказ базы:** в `tests/test_database_failure.py` рядом со счетами — база, доведённая только до `64e64c716a22`: список операций отвечает 500, в журнале `OperationalError`, `no such table: operations`, отметка о скрытых параметрах, без описаний, сумм и токена.
- **Миграции (`tests/test_migrations.py`, `tests/test_smoke.py`):** `TABLES_AT_HEAD` и список таблиц в smoke-тесте и в шаге 1 теста автогенерации пополняются `operations`; один новый тест схемы таблицы — колонки и типы через `pragma_table_info`, имена `pk_operations`, `ck_operations_type`, `ck_operations_op_group`, `ck_operations_amount`, `ck_operations_date`, внешние ключи `ON DELETE CASCADE` и `ON DELETE SET NULL`, индекс `ix_operations_account_id`.
- **Контракт (`tests/test_openapi.py`):** обновление двух списков и таблица новых операций с двумя тестами (идентификаторы, параметры пути и запроса, тела, коды успеха, точный набор кодов; обе формы 422 и единая схема безопасности).
- **Существующие тесты** не расширяются и не удаляются, кроме зафиксированных на составе базы и контракта.

### 15. Документация (README)

Точечная вставка раздела «Операции и балансы» после «Совместный доступ» и до «Проверки»: назначение; шесть маршрутов с телами и кодами; группы и переходы; правила суммы (строка с двумя знаками), даты (обязательна для «Куплено» и «Запланировано»; «сегодня» — дата сервера) и описания; формулы баланса и прогноза; права (владелец и участники — полные, остальные — `404`); удаление счёта удаляет операции; напоминание о миграции (`uv run --locked --directory apps/api alembic upgrade head`; без неё маршруты операций отвечают `500`); два-три примера `curl` через заглушку входа.

## Risks / Trade-offs

- [«Сегодня» — дата сервера в его локальной зоне; при запуске в UTC около полуночи она расходится с датой семьи] → допущение записано (решение 4); затрагивает только кандидатов без даты в момент перехода; настройка зоны добавляется позже без изменения контракта.
- [Литерал `NaN`/`Infinity` в теле — 500 вместо 422] → существующее поведение обработчика ошибок валидации на всех маршрутах с телом (проверено на входе); в это изменение не входит, вынесено в открытые вопросы.
- [Гонки: создание в удаляемый счёт → 500; два одновременных изменения, вместе нарушающие правило даты] → внешний ключ не оставляет сирот, ограничение `ck_operations_date` отвергает вторую запись (500 вместо неверного состояния); для семейного масштаба принято.
- [Доступ участника отозван между чтением ради правила даты и записью] → условие видимости входит в сам оператор записи: 0 строк → 404, ничего не меняется.
- [Доступ участника отозван в момент чтения списка или балансов] → условие видимости входит в само чтение: пустой список или нули, данные счёта не раскрываются.
- [Создание в окне между `get_visible_account` и `INSERT`] → удалённый в этот момент участник успевает создать одну операцию. Окно принято: вставка с условием означала бы `INSERT … SELECT … WHERE`, а цена ошибки — одна операция в счёте, из которого его только что исключили; удалить её может любой участник счёта.
- [Откат миграции удаляет весь учёт] → сказано в README и в отчёте реализации; перед откатом нужна копия базы.
- [Предел суммы `99 999 999.99`] → его изменение — правка ограничения в пакетной миграции; для семейного бюджета в одной валюте предел недостижим.
- [Неполный `Allow` у двух путей с двумя методами] → известное свойство маршрутизатора, задокументировано (решение 6); на сгенерированный клиент не влияет.
- [Контракт растёт: шесть операций меняют сгенерированный клиент] → веб-шаги `pnpm check` вне границы изменения: упавший веб-тест фиксируется в отчёте, `apps/web` не правится.
- [Команда с базой без `DATABASE_URL` попадает в рабочую базу разработки] → каждая команда в задачах получает `DATABASE_URL` явно и выполняется с выводом в терминал (без `>/dev/null`).
- [Существующая база без новой ревизии: маршруты операций отвечают 500] → предупреждение в README и передача миграции человеку в отчёте реализации.

## Migration Plan

1. Применить ревизию на существующих базах: `uv run --locked --directory apps/api alembic upgrade head` с явно заданным `DATABASE_URL`. До этого маршруты операций и балансов отвечают 500; счета и совместный доступ работают как прежде.
2. Клиенты предыдущей версии продолжают работать: прежние операции и схемы не меняются, новых кодов у существующих маршрутов нет.
3. Откат: `alembic downgrade -1` (с явным `DATABASE_URL`) — удаляет таблицу вместе со всеми операциями; код предыдущей ревизии снова работает.
4. Передача человеку: рабочую базу разработки `apps/api/data/app.db` агенты не трогают (бриф §8). Итоговый отчёт реализации обязан отдельным пунктом поручить человеку выполнить `uv run --locked --directory apps/api alembic upgrade head` (адрес базы — по умолчанию, из `apps/api/.env`, если он задан) и перезапустить `pnpm dev:api`.

## Open Questions

- Нужна ли настройка часового пояса для «сегодня» — решится, если сервер будет работать вне зоны семьи (`APP_TIMEZONE`; контракт не меняется).
- Литерал `NaN` в теле запроса даёт 500 на всех маршрутах с телом — исправление обработчика ошибок валидации в `app/main.py` заслуживает отдельного небольшого изменения; на это изменение не влияет.
- Показывать ли автора операции (`created_by`) в ответах и на экране — решается в `operations-fe`; сейчас поле только хранится.
- Разделители строк U+2028 и U+2029 (категории Unicode `Zl` и `Zp`, а не `Cc`) не считаются управляющими символами и проходят в описании операции и в имени счёта — правило текста общее (`app/schemas/text.py`, найдено ревью). Ужесточение меняет поведение способности `accounts` и заслуживает отдельного небольшого изменения; на это изменение не влияет.
