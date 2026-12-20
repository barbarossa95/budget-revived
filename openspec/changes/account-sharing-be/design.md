# Design

## Context

Мотивация — в proposal.md; требования — в `specs/account-sharing/spec.md` и дельте `specs/accounts/spec.md`. Ниже — только то, что определяет подход.

**Что уже есть (`apps/api`; изменения `bootstrap-be`, `telegram-auth-be`, `accounts-be` — последнее архивировано, его правки по итогам ревью находятся в рабочей копии).**

- Защита маршрута — параметр `user: CurrentUser` (`app/api/deps.py`): без действительного токена любой маршрут отвечает 401 `{"detail": "Недействительный или просроченный токен"}` с `WWW-Authenticate: Bearer`; пользователь читается из базы при каждом запросе. Там же — общие описания ответов `UNAUTHORIZED_TOKEN_RESPONSE` (401), `TOO_LARGE_RESPONSE` (413) и зависимость `get_settings`. Единый ответ 404 для счёта — фабрика `account_not_found()` и описание `ACCOUNT_NOT_FOUND_RESPONSE` — объявлены в `app/api/accounts.py`, а не в `deps.py`.
- `get_session` выдаёт одну сессию на запрос и не фиксирует изменения: пишущий маршрут вызывает `session.commit()` сам; фабрика сессий — `expire_on_commit=False`.
- `Base` (`app/models/base.py`): единые имена ограничений (`pk_…`, `uq_…`, `fk_…`, `ix_…`), `utc_now()` и тип `UTCDateTime` (в Python метка всегда осознанная UTC). Модель и доступ к данным живут в одном модуле (`User` + `upsert_user`, `Account` + функции счетов); функции доступа сессию не фиксируют.
- `app/models/account.py`: `Account`; `AccountRole = Literal["owner", "member"]`; `role_of(owner_id, user_id)`; `owned_by(user_id)` — условие владения, на нём построены операторы записи `rename_owned_account` (один `UPDATE … RETURNING`) и `delete_owned_account` (один `DELETE`, возвращает число строк); `visible_to(user_id)` — «единственное место, где решается видимость», сейчас выражен через `owned_by`; `list_visible_accounts` (условие `visible_to`, порядок `created_at`, `id`). Два существующих теста подменяют `visible_to` на `true()`: `test_widened_visibility_does_not_open_management_to_foreign_accounts` (через HTTP ждёт 404 у видимого, но чужого счёта) и `test_write_operators_keep_to_ownership_however_wide_visibility_gets` (без HTTP; в docstring упомянут 404 маршрута).
- Маршруты счетов (`app/api/accounts.py`) — тонкие: `account_response(...)` строит тело счёта, роль — только через `role_of`; в маршрутах нет условия по `owner_id` и литерала роли.
- Контракт: `operationId` строит генератор из метода и пути (`app/core/openapi.py`): сегмент `{x}` → `ByX`, префикс `/api` отбрасывается. Сейчас восемь операций — `getHealth`, `postAuthTelegram`, `postAuthDev`, `getMe`, `getAccounts`, `postAccounts`, `patchAccountsByAccountId`, `deleteAccountsByAccountId`; операций с вложенным путём вида `/api/accounts/{account_id}/…` в файле ещё нет. Файл детерминированно сериализуется; команды `pnpm openapi:export` и `pnpm openapi:check`.
- База: движок приложения включает прагмы на каждом соединении (`foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout=5000`) и создаётся с `hide_parameters=True`. Миграции: `alembic/env.py` импортирует `app.models`, настроены `render_as_batch=True`, `transactional_ddl=True` и `render_item` для `UTCDateTime`; ревизии — `6d152799b612` (`users`) и `fb07b37c0154` (`accounts`); docstring ревизий — по-русски, код — сгенерированный; хуки `alembic.ini` прогоняют новую ревизию через ruff.
- Настройки (`app/core/config.py`): сроки задаются полями вида `…_seconds` с `gt=0` (`jwt_expires_seconds`); `tooling_settings()` задаёт каждое поле явно — тест `test_tooling_settings_are_the_settings_of_an_empty_environment` сверяет набор заданных полей со всеми полями настроек. `apps/api/.env.example` перечисляет все необязательные переменные.
- Тесты: файловая SQLite на тестовую сессию со схемой из миграций (движок приложения — внешние ключи включены); фикстуры `client` и `api` (приложение с отклонениями настроек: `async with api(invite_expires_seconds=3600) as (app, client)`); помощники `tests/helpers.py` (`app_session`, `run_alembic`, `make_test_settings`, `rendered_log`), `tests/telegram.py` (`make_user`, `token_for`, `bearer_headers`, `rejected_requests`, `REJECTED_REQUESTS`, `unique_telegram_id`), `tests/accounts.py` (`make_account`, `NOT_FOUND_BODY`). База общая на сессию, поэтому счёт строк всегда идёт по своим идентификаторам. Метки сдвигаются в прошлое Core-оператором `update(...)`, значения читаются скалярным `SELECT` в новой сессии.
- Тесты, зафиксированные на состоянии «совместного доступа нет» (обновляются — задачи 2.3, 3.2, 3.3, 7.1): `TABLES_AT_HEAD`, список таблиц в песочнице и тест отката на одну ревизию (`tests/test_migrations.py`); список таблиц (`tests/test_smoke.py`); список `operationId` и список защищённых операций (`tests/test_openapi.py`); словарь операций приложения (`tests/test_app.py` — проба генератора `/api/invites/{token}/join` остаётся: она проверяет генератор, а не маршрут); `ACCOUNT_ERROR_RESPONSES` и тест точного набора кодов (`tests/test_openapi.py`); ожидание 404 у видимого, но чужого счёта (`tests/test_accounts.py`, `tests/test_account_model.py`).

**Проверенные факты о платформе** (FastAPI 0.168.3, Starlette 1.11.1, pydantic 2.14.4, SQLAlchemy 2.1.10, Alembic 1.20.1, SQLite 3.53.1). Каждый факт получен запуском в окружении проекта против временных баз во временном каталоге `/private/var/folders/h0/c7js7wkd2dxbbmpph2z8bml40000gn/T/opencode`; проверялось ровно то, что утверждается. Одно нарушение границы при проверке зафиксировано в «Risks» (рабочая база разработки).

- *Зависимость FastAPI выполняется раньше проверки тела обработчика.* Для маршрута `PATCH /items/{account_id}` с параметрами `(account_id: UUID, payload: Body, seen = Depends(dep))`, где `dep` поднимает `HTTPException(404)`: несуществующий счёт + тело, не проходящее схему, — **404**; идентификатор не UUID + то же тело — 422 `uuid_parsing` (параметр проверяется внутри зависимости, раньше её вызова); тот же маршрут без зависимости с неверным телом — **422**. Иначе говоря, поиск счёта зависимостью ломал бы действующее требование «Порядок проверок запроса к счетам» (422 раньше 404).
- *Тексты по умолчанию:* `HTTPException(403).detail == "Forbidden"`, `404` — `"Not Found"`, `409` — `"Conflict"`.
- *Токен:* `secrets.token_urlsafe(32)` даёт 43 символа алфавита `A–Z a–z 0–9 - _` без `=` (500 генераций: длина одна, `=` не встречается).
- *`operationId`* (настоящий генератор `app/core/openapi.py`): `POST /api/accounts/{account_id}/invites` → `postAccountsByAccountIdInvites`; `GET /api/accounts/{account_id}/invites` → `getAccountsByAccountIdInvites`; `DELETE /api/accounts/{account_id}/invites/{invite_id}` → `deleteAccountsByAccountIdInvitesByInviteId`; `GET /api/accounts/{account_id}/members` → `getAccountsByAccountIdMembers`; `DELETE /api/accounts/{account_id}/members/{user_id}` → `deleteAccountsByAccountIdMembersByUserId`; `POST /api/invites/join` → `postInvitesJoin`.
- *Автогенерация* на базе, доведённой до `fb07b37c0154`, по двум моделям решения 2 выдаёт одну ревизию с `down_revision = "fb07b37c0154"`: `op.create_table("account_invites", …)` с ограничениями `op.f("fk_account_invites_account_id_accounts")` и `op.f("fk_account_invites_created_by_users")` (оба `ondelete="CASCADE"`), `op.f("pk_account_invites")`, `op.f("uq_account_invites_token_hash")` и индексом `batch_op.f("ix_account_invites_account_id")`; затем `op.create_table("account_shares", …)` с `op.f("fk_account_shares_account_id_accounts")`, `op.f("fk_account_shares_user_id_users")` (оба `ondelete="CASCADE"`), составным `sa.PrimaryKeyConstraint("account_id", "user_id", name=op.f("pk_account_shares"))` и индексом `batch_op.f("ix_account_shares_user_id")`; в `downgrade` — удаление индексов и таблиц в обратном порядке. Хуки ruff проходят на сгенерированном файле без правок. Повторная автогенерация на базе, доведённой до новой ревизии, даёт пустые `upgrade` и `downgrade`. `downgrade -1` оставляет `accounts`, `alembic_version`, `users`; `downgrade 6d152799b612` — `alembic_version`, `users`.
- *Каскад и уникальность на движке приложения* (внешние ключи включены): один `DELETE` счёта удаляет только его приглашения и доступы (строки других счетов на месте); удаление пользователя-участника удаляет его записи доступа; удаление владельца удаляет его счета, а с ними — приглашения и доступы; запись доступа или приглашение со счётом, которого нет, отвергается (`IntegrityError`, `FOREIGN KEY constraint failed`); повторный `token_hash` — `UNIQUE constraint failed: account_invites.token_hash`.
- *Идемпотентная вставка:* `insert(AccountShare).values(...).on_conflict_do_nothing()` на составном первичном ключе `(account_id, user_id)` даёт `rowcount` 0 без ошибки. После ошибки фиксации сессия обязана получить `rollback()`: её экземпляры истекают, и обращение к их атрибутам, требующее чтения из базы, падает (`MissingGreenlet`) — маршрутам это не угрожает, они не продолжают работу после ошибки базы.
- *Условие видимости* компилируется в `WHERE accounts.owner_id = ? OR accounts.id IN (SELECT account_shares.account_id FROM account_shares WHERE account_shares.user_id = ?)` и вместе с `ORDER BY accounts.created_at, accounts.id` даёт списки владельца, участника и постороннего, как требуют сценарии дельты `accounts`.
- *Адрес базы по умолчанию.* Без `DATABASE_URL` и `Settings()` в `alembic/env.py`, и приложение берут `sqlite+aiosqlite:///./data/app.db`, отсчитанный от `apps/api`, — то есть рабочую базу разработки `apps/api/data/app.db`. Любая команда, работающая с базой, обязана получать `DATABASE_URL` явно (см. «Risks»).
- *Ссылка Telegram:* параметр `startapp` прямой ссылки передаётся Mini App в поле `start_param` (проверено по core.telegram.org/bots/webapps, разделы о запуске из профиля и по прямой ссылке). Ограничение алфавита параметра (`A–Z a–z 0–9 _ -`, до 512 символов) взято из документации прямых ссылок и при планировании на странице не перепроверялось; выбранный формат токена заведомо ему удовлетворяет.

**Границы.** Backend только: `apps/api`, `apps/api/openapi.json`, `apps/api/.env.example` и точечные правки корневого `README.md`. `apps/web`, корневые `package.json` и `pnpm-lock.yaml` сейчас правит параллельное изменение `accounts-fe` — их не трогаем. `README.md` правится только точечными вставками (перечитать файл непосредственно перед правкой, никогда не перезаписывать целиком). Файлы `openspec/specs/*` напрямую не правятся. Рабочая база разработки `apps/api/data` не затрагивается ни одной командой.

## Goals / Non-Goals

**Goals:**

- Шесть тонких маршрутов, защищённых `CurrentUser`, с одной парой проверок доступа для всех маршрутов с `{account_id}` — включая будущие (`operations-be`).
- Видимость остаётся одним выражением (`visible_to`), операторы записи счетов не меняются: правило «управляет только владелец» держится на `owned_by`, а 403 и 404 различаются одной парой функций.
- Приглашение — одноразово показанный токен, хранимый хешем; неизвестный, отозванный и истёкший токен неразличимы ни телом ответа, ни путём выполнения.
- Целостность на уровне базы: составной ключ не даёт дублей доступа, каскады не оставляют сирот, присоединение идемпотентно одним оператором.
- Контракт полон с первого дня (шесть операций, коды 401/403/404/409/413, описания полей для клиента), детерминирован и переэкспортирован; прежние `operationId` не меняются.
- Существующие тесты остаются осмысленными: зафиксированные на состоянии «совместного доступа нет» обновляются вместе с кодом, а не удаляются.

**Non-Goals (уровня дизайна):**

- Слой сервисов или репозиториев; ORM-связи (`relationship`) и коллекции; общие классы ошибок; пагинация участников и приглашений; ограничение числа участников; однократные приглашения и счётчик использований; блок-лист удалённых участников; очистка истёкших приглашений; фоновые задачи; уведомления; составление ссылок на backend.

## Decisions

### 1. Раскладка модулей

| Файл | Ответственность |
| --- | --- |
| `app/models/account.py` | `Account`; новая таблица доступа `AccountShare` (`account_shares`); `owned_by` без изменений; `visible_to` — «владелец или участник»; `find_visible_account`; `is_owned_by`; доступ к участникам: `list_account_members`, `add_account_member`, `remove_account_member` |
| `app/models/account_invite.py` (новый) | таблица приглашений `AccountInvite` (`account_invites`), константы и функции токена, доступ к приглашениям: `count_active_invites`, `create_account_invite`, `list_active_invites`, `revoke_account_invite`, `find_active_invite` |
| `app/schemas/sharing.py` (новый) | `InviteJoinRequest` — тело присоединения; `InviteCreatedResponse` — ответ создания (с токеном); `InviteResponse`, `InviteListResponse` — активные приглашения без токена; `MemberResponse`, `MemberListResponse` — участники |
| `app/api/deps.py` | переезжают `account_not_found()` и описания 404; новые `get_visible_account` (видимый счёт или 404), `require_owner` (403) и описание ответа 403 |
| `app/api/accounts.py` | переименование и удаление отвечают участнику 403 (через `get_visible_account` + `require_owner`); 404 импортируется из `deps.py` |
| `app/api/sharing.py` (новый) | маршруты приглашений, участников и присоединения; построение ответов |
| `app/api/router.py` | подключение маршрутизатора совместного доступа после счетов |
| `app/models/__init__.py` | импорт `AccountShare`, `AccountInvite` — по нему автогенерация и миграции видят таблицы |
| `app/core/config.py`, `apps/api/.env.example` | настройка `invite_expires_seconds` |
| `alembic/versions/<ревизия>_create_account_sharing.py` | ревизия: две таблицы и индексы |
| `apps/api/openapi.json`, `README.md` | переэкспорт контракта; подраздел «Совместный доступ» |

Почему таблица доступа — в `account.py`, а не в общем модуле «совместного доступа»: условие `visible_to` ссылается на `account_shares`, а модуль приглашений и маршруты импортируют `Account`; общий модуль импортировал бы `Account`, а `account.py` — его самого (циклический импорт). С таблицей в `account.py` зависимости идут в одну сторону: `account_invite.py` → `account.py` → `user.py` (импорт `User` нужен для имён участников; `user.py` счёта не импортирует). Вместе с таблицей в `account.py` живут и функции доступа к участникам — модель и её данные в одном модуле, как `upsert_user` у `User`.

Альтернативы: один модуль `app/models/sharing.py` с обеими таблицами и отложенным импортом внутри `visible_to` — скрытая зависимость и строковые имена колонок; проверка доступа зависимостью FastAPI — отвергнута проверенным фактом о порядке проверок (решение 3).

### 2. Модели и таблицы

```python
class AccountShare(Base):
    __tablename__ = "account_shares"

    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)


class AccountInvite(Base):
    __tablename__ = "account_invites"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(INVITE_TOKEN_HASH_LENGTH), unique=True)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
```

- `account_shares` — строка «пользователь — участник счёта». Составной первичный ключ `(account_id, user_id)` (`pk_account_shares`): участник входит в счёт ровно один раз, и именно на нём работает идемпотентная вставка (решение 6). Индекс `ix_account_shares_user_id`: условие видимости ищет счета по `user_id` — правой части составного ключа; он же обслуживает каскад при удалении пользователя. Список участников и удаление фильтруются по `account_id` — левому столбцу ключа, отдельный индекс не нужен.
- `account_invites`: `token_hash` — 64 шестнадцатеричные цифры SHA-256 (`CHAR(64)`), уникальность держит база (`uq_account_invites_token_hash`). `created_by` — владелец, создавший приглашение (диагностика; в ответы не входит). `expires_at` задаёт приложение, как все метки. `revoked_at` — момент отзыва или `NULL`. Индекс `ix_account_invites_account_id` обслуживает подсчёт и список активных приглашений счёта; для семейного масштаба (не более 20 активных) составной индекс с условием «активности» не нужен.
- Внешние ключи — по правилу дизайна `accounts-be` (решение 8): каждая дочерняя таблица счетов объявляет `ondelete="CASCADE"` на ключе к `accounts`, а ключи к `users` — тоже с каскадом. Без каскада на `account_shares.user_id` удаление пользователя отвечало бы ошибкой внешнего ключа, пока он числится участником.
- Связей `relationship()` нет: каскад выполняет база, ORM-коллекции не нужны.
- «Активное приглашение» — строка с `revoked_at IS NULL` и `expires_at > <сейчас>`; одно и то же условие — в подсчёте, списке, отзыве и поиске по токену, поэтому «что видит владелец» и «что принимается при присоединении» не расходятся.
- Отозванные и истёкшие строки не удаляются: хранится момент отзыва, а очистка на этом масштабе не нужна; в предел они не входят.

Альтернатива — открытый токен в колонке `token` (как названо в брифе §7): отвергнута, решение 4. Альтернатива — физически удалять приглашение при отзыве: теряется `revoked_at`, и отзыв требует ветки «уже удалено»; пометка читается тем же условием, что и истечение.

### 3. Видимость, владение и проверки доступа

```python
def visible_to(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Условие «счёт виден пользователю» — единственное место, где решается видимость."""
    return or_(
        owned_by(user_id),
        Account.id.in_(select(AccountShare.account_id).where(AccountShare.user_id == user_id)),
    )


async def find_visible_account(
    session: AsyncSession, *, account_id: uuid.UUID, user_id: uuid.UUID
) -> Account | None:
    statement = select(Account).where(Account.id == account_id, visible_to(user_id))
    return (await session.execute(statement)).scalar_one_or_none()
```

- `owned_by` не меняется: оба оператора записи счетов остаются на нём — «писать может только владелец» по-прежнему решается самим оператором, без окна между чтением и записью. `list_visible_accounts` не меняется: расширившееся `visible_to` автоматически включает общие счета, `role_of` даёт для них `member` — форма ответа и компоненты счёта в контракте не меняются.
- `find_visible_account` разрешает имя `visible_to` в момент вызова — существующие тесты с подменой `visible_to → true()` продолжают работать.
- Две общие проверки в `app/api/deps.py` — обычные функции, которые маршрут вызывает первым делом:
  - `await get_visible_account(session, account_id=…, user_id=…)` — счёт, видимый пользователю, иначе `account_not_found()` (404 `{"detail": "Not Found"}`);
  - `require_owner(account, user_id=…)` — если счёт не принадлежит пользователю, `HTTPException(403, "Forbidden")`.
- Сравнение «счёт принадлежит пользователю» в Python живёт в одном месте — чистой функции модели `is_owned_by(account, user_id)`; её используют `require_owner` (403), присоединение (409 для владельца) и удаление участника (422 для владельца) — в маршрутах, как и раньше, нет условия по `owner_id` и литерала роли.
- Тексты ошибок — константы `deps.py`: `NOT_FOUND_DETAIL = "Not Found"` (его поднимает `account_not_found()` и вложенные маршруты), `FORBIDDEN_DETAIL = "Forbidden"`, `OWNER_ONLY_DESCRIPTION` и `OWNER_ONLY_RESPONSE` (описание 403 для контракта).
- Почему функции в обработчике, а не зависимости FastAPI: зависимость выполняется до проверки тела обработчика (проверенный факт) — `PATCH` участника с неверным телом отвечал бы 403, а несуществующий счёт с неверным телом — 404, что ломает требование «Порядок проверок запроса к счетам». В обработчике проверки идут после всех 422, и порядок становится единым для восьми маршрутов: 401 → 422 (путь и тело) → 404 (счёт) → 403 (владение) → 404 (приглашение или участник). Вложенные маршруты `operations-be` вызывают ту же пару.
- Почему проверка до оператора записи, а не чтение после нуля затронутых строк (как предполагал дизайн `accounts-be`): одна пара функций закрывает и переименование с удалением, и вложенные маршруты, где счёт всё равно нужно прочитать (имя владельца, время создания счёта); успех по-прежнему один оператор записи с условием `owned_by`, а `None` или 0 строк после проверок возможны только в гонке — и снова дают 404.

Таблица решений по статусам (тела ответов — решение 10):

| Маршрут | 401 | 403 | 404 | 409 | 422 |
| --- | --- | --- | --- | --- | --- |
| `POST /api/accounts/{account_id}/invites` | без токена | участник | счёт недоступен или не существует | активных приглашений уже 20 | `account_id` не UUID |
| `GET /api/accounts/{account_id}/invites` | без токена | участник | счёт недоступен или не существует | — | `account_id` не UUID |
| `DELETE /api/accounts/{account_id}/invites/{invite_id}` | без токена | участник | счёт недоступен; приглашение неизвестно, отозвано, истекло или чужое | — | `account_id`, `invite_id` не UUID |
| `GET /api/accounts/{account_id}/members` | без токена | — | счёт недоступен или не существует | — | `account_id` не UUID |
| `DELETE /api/accounts/{account_id}/members/{user_id}` | без токена | участник | счёт недоступен; пользователь не участник | — | идентификаторы не UUID; `user_id` — владелец |
| `POST /api/invites/join` | без токена | — | токен неизвестен, отозван или истёк | отправитель — владелец счёта | тело не проходит схему |
| `PATCH /api/accounts/{account_id}` | без токена | участник | счёт недоступен или не существует | — | тело; `account_id` не UUID |
| `DELETE /api/accounts/{account_id}` | без токена | участник | счёт недоступен или не существует | — | `account_id` не UUID |

### 4. Токен приглашения

- **Генерация:** `secrets.token_urlsafe(INVITE_TOKEN_BYTES)`, `INVITE_TOKEN_BYTES = 32` — 256 бит энтропии, 43 символа `A–Z a–z 0–9 - _`, без `=`. Алфавит и длина выбраны под двух потребителей ссылки, которые составляет фронтенд: сегмент пути `<origin>/join/<token>` (символы безопасны в пути без percent-кодирования) и параметр `startapp` ссылки `https://t.me/<bot_username>/app?startapp=<token>` (Telegram передаёт его Mini App в `start_param`). Backend не строит ни одну из ссылок: в его контракте — только токен.
- **Хранение:** `token_hash = sha256(token.encode("utf-8")).hexdigest()` в уникальной колонке. Почему хеш, а не открытый токен с повторным показом: (1) база лежит в открытом виде и копируется для отладки — при открытом хранении любой снимок `app.db` стал бы набором действующих ссылок в чужие счета; (2) приложению токен нужен только в момент присоединения, где достаточно сравнить дайджест; (3) ссылка короткоживущая и отзывная, её легко перевыпустить — потеря возможности «показать ещё раз» стоит дёшево, а повторный показ — лишний путь утечки (список приглашений, экран, журнал); (4) соль и медленная функция растяжения не нужны: токен — не пароль, а равномерно случайные 256 бит, перебор и радужные таблицы к нему неприменимы; (5) цена — один поиск по уникальному индексу при присоединении.
- **Поиск:** `find_active_invite(session, *, token_hash, now)` — один оператор `SELECT … WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`. Все три исхода присоединения с негодным токеном (неизвестный, отозванный, истёкший) решаются этим одним оператором: ни тело ответа, ни путь выполнения их не различают.
- **Почему сравнение безопасно по времени без `compare_digest`:** предъявленный токен ни с чем не сравнивается — база ищет по вычисленному из него дайджесту. Даже если сравнение в индексе завершается на первом несовпавшем байте, атакующий получает префикс дайджеста, из которого токен не восстановить (стойкость SHA-256 к прообразу). При поиске по открытому токену такой сигнал раскрывал бы префикс самого токена — хранение хеша закрывает и это. Длина предъявленной строки ограничена схемой (128 символов), так что и время хеширования не даёт атакующему ничего.
- **Ввод:** `token` в теле — строка 1–128 символов (`MAX_INVITE_TOKEN_INPUT_LENGTH`); всё, что не найдено как активное приглашение, — 404. Отклонённые токены в журнал не пишутся: на маршрутах совместного доступа нет ни одной записи журнала, как и на маршрутах счетов.

### 5. Приглашения: срок, предел, многоразовость, отзыв

- **Срок.** `expires_at = now + timedelta(seconds=settings.invite_expires_seconds)`; `now` вычисляется в маршруте один раз и передаётся в функцию данных. Настройка — решение 12.
- **Предел.** `MAX_ACTIVE_INVITES_PER_ACCOUNT = 20` — константа модуля `account_invite.py` (не настройка): срок изменяют при эксплуатации, предел — правило продукта, и лишняя переменная означала бы ещё одну строку в README, `.env.example` и тестах настроек. Маршрут создания сначала читает `count_active_invites(...)`: 20 и больше — 409, ничего не создавая. Почему 409, а не 422: в этом проекте 422 — ошибка валидации запроса со стандартным списком в `detail` (бриф §6), а запрос создания корректен и неотличим будь он первым или двадцать первым; отказывает состояние счёта, которое меняется без всякого изменения запроса (отзыв или истечение — и тот же запрос проходит), — это конфликт по брифу §6 и по смыслу кода. 429 означал бы ограничение частоты, 403 или 404 скрывали бы счёт. Почему 20: семейному счёту хватает нескольких ссылок, а предел закрывает бессмысленное накопление и удерживает ответ списка коротким.
- **Многоразовость.** Приглашение действует для любого числа пользователей до отзыва или истечения: бриф §6 — «любой вошедший, кто откроет ссылку», а ссылка в семейном чате одна. Счётчика использований и «однократности» нет. Следствие: удалённый участник возвращается по ещё действующей ссылке — это закреплено сценарием и записано в README (владельцу нужно отозвать ссылки; подсказка в интерфейсе — `account-sharing-fe`).
- **Отзыв.** Один оператор `UPDATE account_invites SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL AND expires_at > ?`: 1 строка — 204 без тела, 0 — 404. Отзывать можно только то, что входит в список активных: приглашение другого счёта, уже отозванное или истёкшее — 404, существование приглашения в другом счёте не раскрывается. Совпадение отзыва с моментом истечения срока — гонка, которую клиент разрешает повторным запросом списка.
- **Список.** `list_active_invites` — то же условие активности, порядок `created_at`, `id` (детерминированный, как у счетов).
- **Создание.** `create_account_invite` добавляет объект в сессию (`session.add`, как `post_account`): после фиксации у объекта заполнены `id` и метки. Повторный хеш при генерации — вероятность 2⁻²⁵⁶, уникальное ограничение превратило бы его в 500; специальная обработка не нужна.

### 6. Присоединение

Маршрут `post_join` — четыре шага, каждый — вызов функции данных:

1. `invite = await find_active_invite(session, token_hash=hash_invite_token(payload.token), now=now)`; `None` — 404 `{"detail": "Not Found"}` (неизвестный, отозванный и истёкший токены неразличимы).
2. `account = await session.get(Account, invite.account_id)`; `None` — 404 (гонка с удалением счёта: строка приглашения каскадом уже уходит).
3. `is_owned_by(account, user.id)` — 409 `{"detail": "Вы владелец этого счёта"}`, до какой-либо записи.
4. `await add_account_member(session, account_id=account.id, user_id=user.id, now=now)` — один оператор SQLite `INSERT INTO account_shares … ON CONFLICT DO NOTHING` (тот же приём, что `upsert_user`): при конкурентных присоединениях ошибок уникальности не бывает; существовавшая строка не трогается, поэтому `joined_at` участника не меняется. Затем один `commit` и ответ `account_response(...)` — та же функция, что у маршрутов счетов (импортируется из `app/api/accounts.py`; обратного импорта нет, цикла нет).

- Тело — `InviteJoinRequest`: `token: str = Field(min_length=1, max_length=128)`, `extra="ignore"` явно (как у `AccountNameRequest`): посторонние поля отбрасываются, подменить через тело ничего нельзя.
- Токен передаётся только в теле: uvicorn пишет в журнал доступа метод и путь каждого запроса, и токен в пути или в параметре оставался бы в журнале; тело журнал доступа не записывает. Поэтому маршрут — `/api/invites/join` без параметров, а не `/api/invites/{token}/join` (пара для генератора `operationId` с таким путём остаётся в `tests/test_app.py` — она проверяет генератор).
- Успех — 200, а не 201: участник — не ресурс, адресуемый этим запросом; повторное присоединение ничего не создаёт.

### 7. Участники

- **Список.** `list_account_members(session, *, account)` возвращает последовательность `AccountMember` — замороженный dataclass с полями `user_id`, `name`, `role`, `joined_at`: первым — владелец (`role` — через `role_of`, `joined_at` — `account.created_at`, имя — скалярный `SELECT` по `account.owner_id`), затем участники из `account_shares`, соединённые с `users` ради текущего имени, в порядке `created_at`, `user_id`. Почему у владельца `joined_at` равен времени создания счёта: поле не бывает пустым (в сгенерированном клиенте — один тип `string`), владелец — участник счёта с момента его возникновения, и он всегда идёт первым: запись доступа может появиться только после счёта.
- **Удаление.** После `get_visible_account` и `require_owner`: если `is_owned_by(account, user_id)` — 422 (решение 10); иначе один оператор `DELETE FROM account_shares WHERE account_id = ? AND user_id = ?`: 1 строка — 204, 0 — 404 (не участник, уже удалён, не существует или участник другого счёта).
- **Потеря доступа.** Серверных сессий и кэшей доступа нет: каждый запрос читает базу, поэтому после одного `DELETE` счёт исчезает из `GET /api/accounts` удалённого, а все маршруты с `{account_id}` отвечают ему 404 — как постороннему, не 403. Правило для следующих изменений: любой маршрут с `{account_id}` начинает с `get_visible_account`; тогда операции счёта автоматически закроются для удалённого участника без отдельной работы.

### 8. Схемы запроса и ответа (`app/schemas/sharing.py`)

Описания полей попадают в контракт, а из него — в JSDoc сгенерированного клиента, поэтому смысл полей записан в самих полях (как у `AccountResponse`).

| Схема | Поля | Назначение |
| --- | --- | --- |
| `InviteJoinRequest` | `token: str` (1–128) | тело присоединения; `extra="ignore"` явно |
| `InviteCreatedResponse` | `id: UUID`, `token: str`, `expires_at: datetime`, `created_at: datetime` — все обязательные | ответ 201 создания; `token` — «Токен приглашения. Возвращается только в этом ответе, повторно недоступен.» |
| `InviteResponse` | `id: UUID`, `created_at: datetime`, `expires_at: datetime` | элемент списка активных приглашений — без токена |
| `InviteListResponse(RootModel[list[InviteResponse]])` | — | «Активные приглашения счёта в порядке создания.» |
| `MemberResponse` | `user_id: UUID`, `name: str`, `role: AccountRole`, `joined_at: datetime` | участник; `joined_at` — «Момент присоединения (ISO 8601, UTC); у владельца — момент создания счёта.» |
| `MemberListResponse(RootModel[list[MemberResponse]])` | — | «Владелец и участники счёта: владелец первым, далее по времени присоединения.» |

- `RootModel[list[…]]`, а не `list[…]`: именованный компонент массива без служебного заголовка `Response Get…` в контракте (решение 5 дизайна `accounts-be`).
- Ответ присоединения — существующий `AccountResponse` (новой схемы нет): `role` для присоединившегося равен `member` по построению.
- `AccountRole` импортируется из `app/models/account.py` — перечисление `owner`/`member` в контракте остаётся одним.

### 9. Маршруты (`app/api/sharing.py`) и порядок регистрации

Один `APIRouter` без префикса, пути записаны целиком относительно `/api`; `api_router.include_router(router)` — после счетов. Порядок регистрации задаёт порядок `operationId` в схеме (закреплено тестом):

| № | Функция | Маршрут | `summary` | `status_code` / `response_model` | `responses` |
| --- | --- | --- | --- | --- | --- |
| 1 | `post_invite` | `POST /accounts/{account_id}/invites` | «Создание приглашения» | 201, `InviteCreatedResponse` | 401, 403, 404, 409 |
| 2 | `get_invites` | `GET /accounts/{account_id}/invites` | «Активные приглашения» | 200, `InviteListResponse` | 401, 403, 404 |
| 3 | `delete_invite` | `DELETE /accounts/{account_id}/invites/{invite_id}` | «Отзыв приглашения» | 204, `Response` | 401, 403, 404 |
| 4 | `get_members` | `GET /accounts/{account_id}/members` | «Участники счёта» | 200, `MemberListResponse` | 401, 404 |
| 5 | `delete_member` | `DELETE /accounts/{account_id}/members/{user_id}` | «Удаление участника» | 204, `Response` | 401, 403, 404 |
| 6 | `post_join` | `POST /invites/join` | «Присоединение по приглашению» | 200, `AccountResponse` | 401, 404, 409, 413 |

- Имена функций маршрутов отличаются от имён функций данных (`revoke_account_invite`, `list_account_members`, …): модуль маршрутов импортирует и те и другие.
- Docstring маршрутов — документация для автора клиента: у создания сказано, что токен показывается один раз, что ссылку составляет клиент (`<origin>/join/<token>` или `https://t.me/<bot_username>/app?startapp=<token>`) и что сверх 20 активных приглашений ответ — 409; у списка приглашений — что токены не возвращаются; у присоединения — что токен передаётся в теле и что для владельца счёта ответ — 409; у списка участников — порядок.
- Ответы 204 — как у удаления счёта: `status_code=204`, `response_class=Response`, возврат `Response(status_code=204)` (пустое тело без `Content-Type`).
- `POST …/invites` тела не имеет и `requestBody` в контракте не объявляет; 413 описывает только маршрут с телом (`post_join`), как у существующих маршрутов.
- Столкновения маршрутов нет: путь `/api/accounts/{account_id}` не совпадает с `/api/accounts/{account_id}/invites` (лишний сегмент), `GET /api/accounts/{account_id}` не существует; 405 и заголовок `Allow` не меняются у существующих путей.

### 10. Ошибки и порядок проверок

| Ситуация | Код | Тело | Где создаётся |
| --- | --- | --- | --- |
| Нет или недействительный токен доступа | 401 | `{"detail": "Недействительный или просроченный токен"}` + `WWW-Authenticate: Bearer` | `unauthorized()` (без изменений) |
| Счёт не существует или недоступен | 404 | `{"detail": "Not Found"}` | `account_not_found()` — переезжает в `deps.py` |
| Приглашение или участник не найдены; токен приглашения негоден | 404 | `{"detail": "Not Found"}` | `HTTPException(404, NOT_FOUND_DETAIL)` в `app/api/sharing.py` |
| Управление счётом участником | 403 | `{"detail": "Forbidden"}` | `require_owner()` в `deps.py` |
| Превышен предел активных приглашений | 409 | `{"detail": "Слишком много активных приглашений"}` | `app/api/sharing.py` |
| Присоединение владельца к своему счёту | 409 | `{"detail": "Вы владелец этого счёта"}` | `app/api/sharing.py` |
| Попытка удалить владельца из участников | 422 | `{"detail": "Владелец счёта не может быть удалён из участников"}` | `app/api/sharing.py` |
| Ошибка валидации (путь, тело) | 422 | `{"detail": [...]}` — стандартный список | FastAPI |
| Тело больше 64 КиБ | 413 | `{"detail": "Тело запроса превышает 64 КиБ"}` | middleware (без изменений) |
| Ошибка базы | 500 | `{"detail": "Internal Server Error"}` | общий обработчик (без изменений) |

- 403 — `{"detail": "Forbidden"}` (текст FastAPI по умолчанию), по той же логике, что 404 `{"detail": "Not Found"}`: код состояния несёт смысл, клиент показывает русское сообщение по коду (участнику и так недоступны элементы управления — бриф §7 `account-sharing-fe`), а описание для документации — `OWNER_ONLY_DESCRIPTION` («Счёт доступен пользователю, но управлять им может только владелец»).
- 409 и «деловой» 422 несут русские пояснения: по одному коду клиент не отличит причину (предел или свой счёт), а тексты безопасны — не раскрывают ни токенов, ни чужих данных.
- 422 у `delete_member` в контракте один — предусмотренный FastAPI (модель ошибок валидации): OpenAPI допускает один ответ на код. Тело «делового» 422 (строка в `detail`) закреплено требованием «Владелец не удаляется из участников» и тестами; клиент различает случаи по форме `detail` (список или строка).
- В контракте у `patchAccountsByAccountId` и `deleteAccountsByAccountId` появляется 403 с тем же описанием `OWNER_ONLY_DESCRIPTION`; у четырёх операций счетов больше ничего не меняется.
- Порядок проверок — решение 3; тесты закрепляют его для каждого маршрута, включая «участник + неверное тело → 422, а не 403».

### 11. Каскадное удаление

- Маршрут `delete_account` не меняется в части данных: один `DELETE` счёта, а приглашения и доступы снимает база (`ON DELETE CASCADE` на движке приложения). Никаких явных удалений из дочерних таблиц в маршруте нет — иначе потребовалась бы транзакция из трёх операторов и ветка «счёт уже удалён».
- Удаление пользователя в API отсутствует; каскад на уровне базы (`users` → `account_shares.user_id`, `account_invites.created_by`, `accounts.owner_id` → дочерние таблицы) закрепляется тестами без HTTP на движке приложения — как «Счета не остаются без владельца».
- Правило для следующих изменений (`operations-be`): каждая дочерняя таблица счетов объявляет `ondelete="CASCADE"` на ключе к `accounts` — тогда удаление счёта одним оператором снимает и операции.

### 12. Настройка срока приглашения

- `Settings.invite_expires_seconds: int = Field(default=DEFAULT_INVITE_EXPIRES_SECONDS, gt=0)`, `DEFAULT_INVITE_EXPIRES_SECONDS = 7 * 24 * 60 * 60` (604 800) — переменная `INVITE_EXPIRES_SECONDS`, имя и правило диапазона — как у `JWT_EXPIRES_SECONDS`. Секретом не является, валидируется при создании настроек.
- `tooling_settings()` передаёт поле явно (тест требует, чтобы каждое поле было задано); `tests/helpers.py::make_test_settings` не меняется (значение по умолчанию подходит), `child_environment` не меняется (переменная необязательная и не влияет на запуск).
- `apps/api/.env.example` получает блок `INVITE_EXPIRES_SECONDS=604800` с комментарием (образец остаётся полной рабочей конфигурацией).
- Предел приглашений настройкой не становится (решение 5).

### 13. Миграция

- Автогенерация на временной файловой базе, доведённой до текущей `head`, с **явно заданным** `DATABASE_URL`: `alembic revision --autogenerate -m "create account sharing"`. Docstring ревизии переписывается по-русски (назначение таблиц, каскады, «активное» приглашение), код остаётся сгенерированным. Ожидаемое содержимое — в проверенных фактах: одна ревизия после `fb07b37c0154`, две таблицы, два индекса, составной первичный ключ и уникальность `token_hash`.
- После генерации: `alembic upgrade head` на той же временной базе создаёт `account_invites`, `account_shares`, `accounts`, `alembic_version`, `users`; повторная автогенерация в песочнице (тест `test_autogeneration_on_migrated_database_produces_empty_revision`) даёт пустую ревизию — расхождений модели и миграции нет, в том числе по `ondelete` и составному ключу.
- Откат: `alembic downgrade -1` удаляет обе таблицы — приглашения и доступы теряются; для доступа это восстановимо (новые ссылки), данные счетов не затрагиваются.
- Существующая база разработки до миграции: `GET /api/accounts` отвечает 500 (условие видимости читает `account_shares`) — в README уже есть предупреждение этого вида для счетов; оно дополняется.

### 14. Контракт

- Шесть новых операций с `operationId` из проверенных фактов; новые компоненты — `InviteJoinRequest`, `InviteCreatedResponse`, `InviteResponse`, `InviteListResponse`, `MemberResponse`, `MemberListResponse`; у `patchAccountsByAccountId` и `deleteAccountsByAccountId` добавляется 403. Прежние восемь `operationId`, схемы `AccountResponse`, `AccountListResponse`, `AccountNameRequest` и схема безопасности не меняются.
- Ожидаемый список `operationId` в порядке регистрации (тест `test_all_operation_ids_are_unique`): `getHealth`, `postAuthTelegram`, `postAuthDev`, `getMe`, `getAccounts`, `postAccounts`, `patchAccountsByAccountId`, `deleteAccountsByAccountId`, `postAccountsByAccountIdInvites`, `getAccountsByAccountIdInvites`, `deleteAccountsByAccountIdInvitesByInviteId`, `getAccountsByAccountIdMembers`, `deleteAccountsByAccountIdMembersByUserId`, `postInvitesJoin`.
- Ожидаемый список защищённых операций в порядке отсортированного файла (тест `test_security_scheme_is_declared_once_and_only_for_protected_routes`): `getAccounts`, `postAccounts`, `deleteAccountsByAccountId`, `patchAccountsByAccountId`, `getAccountsByAccountIdInvites`, `postAccountsByAccountIdInvites`, `deleteAccountsByAccountIdInvitesByInviteId`, `getAccountsByAccountIdMembers`, `deleteAccountsByAccountIdMembersByUserId`, `postInvitesJoin`, `getMe` (пути сортируются лексикографически: `/api/accounts` < `/api/accounts/{account_id}` < `…/invites` < `…/invites/{invite_id}` < `…/members` < `…/members/{user_id}` < `/api/health` < `/api/invites/join` < `/api/me`; внутри одного пути методы — по алфавиту: `delete` < `get` < `patch` < `post`).
- Описание операции `getAccounts` дополняется словами о собственных и общих счетах (сценарий «Описания для клиента» дельты `accounts`); тест `test_accounts_descriptions_for_the_client_are_in_the_contract` проверяет подстроку «в порядке создания» и остаётся зелёным.
- Переэкспорт (`pnpm openapi:export`) выполняется после каждого изменения маршрутов и схем; `pnpm openapi:check` — зелёный. Контракт других авторов не перезаписывается «своей» версией: перед экспортом убедиться, что рабочая копия `apps/api/openapi.json` актуальна для текущего кода (`pnpm openapi:check` до начала работы), иначе сначала разобраться, чьи правки не экспортированы.

### 15. Стратегия тестов

Все тесты — на схеме из миграций, через движок приложения (внешние ключи включены); время не подменяется — метки сдвигаются в прошлое напрямую в базе, как в тестах счетов.

- **Три пользователя в каждом тесте изоляции:** владелец, участник, посторонний — `make_user` трижды, токены — `token_for`; счета — `make_account`; помощники нового `tests/sharing.py`: `INVITES_PATH`/`MEMBERS_PATH` и построители адресов, `JOIN_PATH = "/api/invites/join"`, `FORBIDDEN_BODY = {"detail": "Forbidden"}`, `make_invite(app, *, account_id, created_by, token=None, created_at=None, expires_at=None, revoked_at=None) -> tuple[uuid.UUID, str]` (строка приглашения напрямую в базе, хеш — функцией приложения; возвращает `id` и токен), `make_member(app, *, account_id, user_id, created_at=None)`.
- **Без HTTP (`tests/test_account_model.py`, новый `tests/test_sharing_model.py`):** `visible_to` и `find_visible_account` для владельца, участника и постороннего; `is_owned_by`; `list_account_members` (владелец первым, порядок участников, текущее имя); `add_account_member` идемпотентен (второй вызов — `False`, строка одна, `joined_at` прежний); `remove_account_member` — 1 и 0; функции токена (`generate_invite_token` — 43 символа алфавита, 100 генераций различны; `hash_invite_token` — 64 шестнадцатеричные цифры, равен SHA-256, не равен токену); функции приглашений (активность по `revoked_at` и `expires_at`: неизвестный, отозванный и истёкший — `None`; список и подсчёт — только активные; отзыв — 1, повторно и для чужого счёта — 0; функции записи не фиксируют сессию); метки созданных строк — осознанные UTC; каскады: один `DELETE` счёта снимает его приглашения и доступы, другие счета не затронуты; удаление пользователя снимает его доступы, удаление владельца — счета с приглашениями и доступами; запись доступа и приглашение без счёта и без пользователя отвергается (`IntegrityError`); повторный `token_hash` отвергается.
- **Через HTTP (`tests/test_sharing.py`):** жизненный цикл приглашения (создание → список → отзыв → повторный отзыв 404 → присоединение 404); срок (по умолчанию 604 800, через `api(invite_expires_seconds=3600)` — 3600; истёкшее приглашение — `expires_at` сдвигается в прошлое обновлением базы — 404 и отсутствие в списке); предел (20 строк через `make_invite` → 21-е создание 409; отзыв через API → создание 201; истёкшая строка предел не держит); присоединение (200 с `role: "member"`, счёт в списке пользователя; идемпотентность — тот же ответ и неизменный список участников; 409 владельца; 404 для неизвестного, отозванного и истёкшего токена — три ответа совпадают по статусу, заголовкам и телу; 422 для `{}`, `null`, числа, пустой строки, 129 символов; токена нет в адресе запроса); участники (список владельцем и участником совпадает, владелец первым с `joined_at` счёта; удаление → 204, повторно → 404, участник другого счёта → 404; владелец → 422; после удаления — счёт исчез из списка, участники, приглашения, `PATCH` и `DELETE` — 404); права (матрица 403/404 из таблицы решения 3, одинаковые 404 для чужого и несуществующего счёта); 401 (шесть операций × девять отвергнутых запросов `rejected_requests`, тело побайтно равно ответу `GET /api/me`); порядок проверок (без токена не-UUID → 401; с токеном не-UUID вложенного идентификатора для несуществующего счёта → 422; посторонний → 404 раньше вложенного поиска; участник → 403 раньше вложенного поиска; `PATCH` участника с неверным телом → 422, с верным → 403); идентификаторы не UUID → 422 `uuid_parsing` по `["path", "…"]`, одинаково для двух пользователей; 413 на теле больше 64 КиБ у присоединения; многоразовость (двое по одной ссылке; возврат удалённого по действующей ссылке); формат токена; хеш в базе после создания через API.
- **Неразглашение:** в `tests/test_sharing.py` — после серии запросов (создание, успешное и отклонённое присоединение, 409, отзыв, удаление) собранный журнал (`caplog.at_level(logging.DEBUG, logger="app")`, `rendered_log`) и тела 404/409/500 не содержат токена и его хеша; в `tests/test_database_failure.py` — база, доведённая только до `fb07b37c0154`: `POST /api/invites/join` → 500, в журнале `OperationalError`, `no such table: account_invites`, отметка о скрытых параметрах, нет токена приглашения, его хеша и токена доступа.
- **Контракт (`tests/test_openapi.py`):** операции и `operationId`; параметры пути (`account_id`, `invite_id`, `user_id` — `in: path`, `required`, `string`/`uuid`); тела и коды успеха по решению 9; документированные ошибки с моделью `ErrorResponse` (401 везде; 403 у четырёх операций только для владельца; 404 у всех шести и — новый — у `PATCH`/`DELETE` счета; 409 у создания приглашения и присоединения; 413 у присоединения); точный набор кодов каждой операции (расширяется тест `test_accounts_operations_document_exactly_the_planned_codes` и добавляется аналог для шести новых); компоненты схем по решению 8; список защищённых операций.
- **Миграции (`tests/test_migrations.py`, `tests/test_smoke.py`):** `TABLES_AT_HEAD = ["account_invites", "account_shares", "accounts", "alembic_version", "users"]` (тот же список в smoke-тесте и в шаге 1 теста автогенерации в песочнице с добавлением `probe`); колонки и типы обеих таблиц через `pragma_table_info` и сравнение с моделью; имена ограничений в `CREATE TABLE` (`pk_account_shares`, `uq_account_invites_token_hash`, внешние ключи с `ON DELETE CASCADE`); `pragma foreign_key_list` (по две строки `CASCADE` на таблицу); индексы `ix_account_invites_account_id`, `ix_account_shares_user_id` (не утверждать, что они единственные); на прямом соединении с `PRAGMA foreign_keys=ON` строка без счёта отвергается, удаление счёта удаляет его приглашения и доступы; без прагмы — не удаляет; `downgrade -1` снимает две таблицы, `downgrade 6d152799b612` — ещё и `accounts`, повторный `upgrade head` возвращает всё; метки, записанные прямо SQL, читаются осознанными UTC.
- **Существующие тесты:** `test_widened_visibility_does_not_open_management_to_foreign_accounts` ждёт 403 (вместо 404) и тело `{"detail": "Forbidden"}`; в `tests/test_account_model.py` исправляется docstring («маршрут отвечает 403»), ожидания не меняются; в `tests/test_accounts.py` добавляются настоящий участник и посторонний (через `make_member`): общие счета в списке с `role: "member"` и порядком по времени создания счёта, `PATCH`/`DELETE` участника — 403, постороннего — 404.

### 16. Документация (README)

Точечные правки корневого `README.md`:

- раздел «Счета»: фраза «пока возвращаются только собственные счета, поэтому `role` каждого элемента равен `owner`» заменяется на «собственные счета и счета, к которым предоставлен доступ (`role` — `owner` и `member` соответственно)»; абзац об ошибках дополняется: участнику переименование и удаление отвечают `403`;
- новый раздел «Совместный доступ» после «Счета»: назначение; шесть маршрутов с телами и кодами; токен показывается один раз и хранится хешем; ссылки составляет веб-клиент (`<origin>/join/<token>`, для Telegram — `https://t.me/<bot_username>/app?startapp=<token>`), в теле запроса токен передаётся потому, что журнал доступа записывает адреса; срок и предел; ошибки (`403` участнику, `404` для негодной ссылки, `409`, `422`); предупреждение об удалённом участнике и действующих ссылках; напоминание о миграции (`uv run --locked --directory apps/api alembic upgrade head` — без таблиц совместного доступа `GET /api/accounts` отвечает `500`); примеры `curl` (создание приглашения, присоединение вторым пользователем, список участников, отзыв);
- таблица настроек: строка `INVITE_EXPIRES_SECONDS`.

## Risks / Trade-offs

- [Ссылка уходит не тому адресату или остаётся в истории чата] → срок 7 дней по умолчанию (настраивается), отзыв в один запрос, список активных приглашений у владельца, токен только в теле запроса и только хеш в базе.
- [Удалённый участник возвращается по действующей ссылке] → записано в README и закреплено сценарием; подсказка «отзовите ссылки» при удалении участника — `account-sharing-fe`; блок-лист — вне рамок.
- [Гонки: предел превышен на единицу; присоединение к удаляемому счёту даёт 500] → для семейного масштаба принято; внешний ключ не оставляет сирот, повторное присоединение идемпотентно.
- [Соблазн сделать проверку доступа зависимостью FastAPI] → причина отказа записана (решение 3) и закреплена тестом «участник + неверное тело → 422, а не 403».
- [Контракт растёт: шесть операций меняют сгенерированный клиент] → веб-шаги `pnpm check` вне границы изменения: упавший веб-тест, зафиксированный на составе операций, записывается в отчёт с текстом ошибки, `apps/web` не правится.
- [Команда с базой без `DATABASE_URL` попадает в рабочую базу разработки] → каждая команда в задачах получает `DATABASE_URL` явно и выполняется с выводом в терминал (без `>/dev/null`); во время планирования такой случай произошёл и был устранён (состояние рабочей базы восстановлено, подробности — в отчёте планировщика).
- [422 двух форм — список валидации и строка пояснения] → форма различима по типу `detail`; строка закреплена требованием и тестами; код задан брифом §7.
- [Существующая база без новой ревизии: `GET /api/accounts` отвечает 500] → предупреждение в README, как для счетов; миграция обязательна при обновлении.

## Migration Plan

1. Применить ревизию на существующих базах: `uv run --locked --directory apps/api alembic upgrade head` с явно заданным `DATABASE_URL`. До этого `GET /api/accounts` отвечает 500 — условие видимости читает `account_shares`.
2. Клиенты предыдущей версии продолжают работать: прежние операции и схемы не меняются, у `PATCH`/`DELETE` счёта появляется новый код 403, который старый клиент показывает как общую ошибку.
3. Откат: `alembic downgrade -1` (с явным `DATABASE_URL`) — удаляет таблицы приглашений и доступов; код предыдущей ревизии снова работает, доступ участникам выдаётся заново по новым ссылкам.

## Open Questions

- Блокировать ли повторное присоединение удалённых участников (блок-лист на уровне счёта) — решается в следующем изменении о совместном доступе; сейчас поведение закреплено сценарием и README.
- Показывать ли владельцу число использований приглашения и дату последнего присоединения — данных для этого нет (`account_shares.created_at` есть у каждого участника, но связь «приглашение → участник» не хранится); не влияет на контракт этого изменения.
- Подсказывать ли в интерфейсе отозвать ссылки при удалении участника — `account-sharing-fe`.
