# Design

## Context

Репозиторий после `bootstrap-be`: корень монорепозитория — `package.json` (скрипты `dev`, `test`, `lint`, `typecheck`, `openapi:export`, `openapi:check`, `check`, запускающие uv с `--locked --directory apps/api`), `pnpm-workspace.yaml` (`apps/*`), `.gitignore`, `.gitattributes` (`* text=auto eol=lf`), `.editorconfig` (2 пробела для JS/TS/JSON/YAML, LF), `.nvmrc` (`26`), `README.md` на русском. Каталога `apps/web` нет; `node_modules` пуст.

Контракт `apps/api/openapi.json` (OpenAPI 3.1.0): одна операция `getHealth` — `GET /api/health`, ответы 200 `HealthResponse {status: "ok", database: "ok"}` и 503 `HealthDegradedResponse {status: "degraded", database: "unavailable"}`; без `servers`, без тегов. Сервер разработки API слушает `127.0.0.1:8000` (uvicorn с `--reload`); CORS по умолчанию разрешает `http://localhost:5173`.

Ограничения, определяющие подход:

- `apps/api/tests/test_scripts.py` проверяет корневой `package.json`: каждый скрипт из списка `API_SCRIPTS` (`dev`, `test`, `lint`, `typecheck`, `openapi:export`, `openapi:check`) состоит только из команд `uv run --locked --directory apps/api …`; `check` — цепочка `&&` из шагов `pnpm <скрипт>`, среди которых обязаны быть `pnpm lint`, `pnpm typecheck`, `pnpm openapi:check`, `pnpm test`. Прежний корневой `dev` переименовывается в `dev:api`, поэтому единственное изменение в `apps/api` — замена `"dev"` на `"dev:api"` в `API_SCRIPTS` (одна строка); тест `check` менять не нужно.
- Сгенерированный клиент в git не попадает, но проверки (`tsc`, тесты) его импортируют.
- Требования — в `specs/api-client-generation/spec.md` и `specs/app-shell/spec.md`.

## Goals / Non-Goals

**Goals:**

- Каркас `apps/web`, в который следующие `-fe` изменения добавляют только экраны и хуки, не настраивая инструменты заново.
- Клиент API, который всегда соответствует контракту и получается одной командой без Python.
- Одна точка отправки запросов с нормализованными ошибками — место для `Authorization` в `telegram-auth-fe`.
- Общие правила оболочки (русская локаль, мобильная вёрстка, 404, защита от падения, тексты ошибок), которым следуют все экраны.
- Единая `pnpm check`, покрывающая обе части проекта, и совместный запуск без изменения проверок API.

**Non-Goals:**

- Аутентификация, Telegram, счета, операции — в своих изменениях; «Счета» здесь только заглушка.
- Прод-топология и деплой: решается только топология разработки (прокси).
- CI, PWA/offline, i18n, дата-локали (`dayjs`), проработанная тема оформления.

## Decisions

### 1. Маршрутизация: react-router 8 в декларативном режиме

В реестре npm нет react-router 9: `latest` — 8.5.5 (тег `version-7` — 7.18.8), пакет `react-router-dom` остановился на 7.18.8 и для 8-й мажоры не выпускается. Берётся `react-router@^8.5.5`, импорты — из `react-router`.

Декларативный режим в 8-й мажоре — тот же: `<BrowserRouter>` + `<Routes>`/`<Route>`, навигация `Link`/`NavLink`/`useNavigate`, вложенные маршруты через `<Outlet/>`. Режимы Data и Framework (loaders/actions, `errorElement`, `RouterProvider`) не используются: данные приходят из хуков TanStack Query, ошибки рендера — в границу ошибок (решение 10). Peer-зависимости: React ≥ 19.2.7, Node ≥ 22.22 — совместимы со стеком.

Альтернативы: Data-режим (`createBrowserRouter`) — даёт loaders, но они дублируют TanStack Query и потребовали бы второго слоя кэширования; остаться на 7.x — нет причин, 8.x — текущая стабильная мажора.

### 2. Версии зависимостей

Версии проверены в реестре npm 19.12.2026; в `package.json` — диапазоны `^`, точные версии фиксирует `pnpm-lock.yaml`.

| Пакет | Версия | Примечание |
| --- | --- | --- |
| react, react-dom | 19.3.1 | |
| @types/react, @types/react-dom | 19.3.4, 19.3.0 | peer для react-router ≥ 19.2 |
| react-router | 8.5.5 | мажоры 9 нет |
| @tanstack/react-query | 5.108.9 | peer `@orval/query` ≥ 4 |
| antd | 6.7.4 | peer react ≥ 18; патч для React 19 не нужен |
| @ant-design/icons | 6.3.4 | зависимость antd, объявляется явно для прямых импортов |
| vite | 8.4.4 | Node `^20.19.0 \|\| >=22.12.0` |
| @vitejs/plugin-react | 6.3.1 | peer `vite ^8.0.0`, babel/react-compiler — необязательные |
| vitest | 5.1.2 | peer `vite ^6.4.0 \|\| ^7 \|\| ^8`; Node `^22.12 \|\| ^24 \|\| >=26` |
| jsdom | 31.3.0 | необязательный peer vitest — объявляется явно |
| @testing-library/react | 16.3.3 | peer `@testing-library/dom ^10` |
| @testing-library/dom | 10.4.2 | объявляется явно |
| @testing-library/jest-dom | 8.0.0 | peer `vitest >=5 <6` |
| @testing-library/user-event | 14.6.15 | |
| typescript | 6.0.3 | не 7.1.2 — см. ниже |
| eslint, @eslint/js | 10.17.0, 10.0.1 | только flat config |
| typescript-eslint | 8.76.0 | peer `typescript >=4.8.4 <6.1.0` |
| eslint-plugin-react-hooks | 7.1.1 | `configs.flat.recommended` |
| prettier | 3.10.3 | peer orval `>=3.0.0` |
| orval | 8.54.0 | только ESM; Node ≥ 22.19 |
| @types/node | 26.6.12 | для `vite.config.ts`, `orval.config.ts` |

`dependencies` — react, react-dom, react-router, @tanstack/react-query, antd, @ant-design/icons; `devDependencies` — всё остальное из таблицы.

TypeScript 6.0 вместо `latest` 7.1.2: typescript-eslint 8.76.0 поддерживает `typescript <6.1.0`, а без него нет линтера типов. 6.0 — переходный релиз с изменёнными умолчаниями, поэтому в `tsconfig.json` всё задаётся явно: `strict`, `types` (в 6.0 по умолчанию `[]`), `target`, `module`, `moduleResolution: bundler` (`baseUrl` устарел — псевдонимы путей не вводятся), `verbatimModuleSyntax`, `noEmit`. Переход на 7.x — отдельное изменение после поддержки typescript-eslint.

### 3. Каркас `apps/web`: Vite + React 19 + TypeScript strict

Пакет `@budgen/web` (`private`, `"type": "module"` — конфигурация orval 8 пишется в стиле ESM). Один `tsconfig.json` на приложение, тесты и конфигурационные файлы (`include: ["src", "vite.config.ts", "orval.config.ts"]`); проверка типов — `tsc --noEmit` в строгом режиме. Конфигурация Vitest живёт в `vite.config.ts` (секция `test`, `/// <reference types="vitest/config" />`), чтобы тесты и сборка разделяли настройки Vite.

Структура:

```
apps/web
├── package.json
├── index.html              # lang="ru", viewport-fit=cover, фавикон
├── public/favicon.svg      # иконка сайта
├── vite.config.ts          # React-плагин, порт 5173, прокси /api, секция test
├── tsconfig.json
├── eslint.config.js
├── .prettierrc, .prettierignore
├── orval.config.ts
└── src/
    ├── main.tsx            # точка входа: StrictMode → AppProviders → маршруты
    ├── app/                # App.tsx (маршруты), AppShell.tsx, AppProviders.tsx (сборка провайдеров),
    │                       # ErrorBoundary.tsx, RouteErrorBoundary.tsx, PageTitle.tsx, queryClient.ts,
    │                       # theme.ts, styles.css
    ├── pages/              # HomePage, AccountsPage (заглушка), NotFoundPage
    ├── shared/api/         # mutator.ts, errors.ts, generated/ (не в git)
    └── test/               # setup.ts (заглушки matchMedia, ResizeObserver), render.tsx (renderApp),
                            # a11y.ts, css.ts, тесты конфигурации (eslint.config.js, vite.config.ts, git)
```

Тесты лежат рядом с проверяемыми файлами (`*.test.tsx`). Псевдонимы импортов (`@/…`) не вводятся: относительные пути не требуют настройки в четырёх инструментах.

Альтернативы: три `tsconfig` по шаблону Vite (`tsc -b`) — разделяют окружения браузера и Node, но при `noEmit` дают только лишние файлы; псевдонимы — удобны при глубокой вложенности, которой пока нет.

### 4. Корневые скрипты: `dev:api` и `dev:web` запускают части по отдельности

Совместной команды запуска нет — решение владельца продукта: API и веб-приложение запускаются независимо, каждое в своём терминале (`pnpm dev:api` и `pnpm dev:web`), и README это описывает. Прежняя команда API сохраняется под именем `pnpm dev:api`; скрипты `test`, `lint`, `typecheck`, `openapi:export`, `openapi:check` не меняются.

| Скрипт корня | Значение | Что делает |
| --- | --- | --- |
| `dev:api` | `uv run --locked --directory apps/api api-dev` | API (прежний `dev`) |
| `dev:web` | `pnpm --filter @budgen/web dev` | веб-сервер разработки (с регенерацией клиента) |
| `build` | `pnpm --filter @budgen/web build` | сборка `apps/web/dist` |
| `gen:api` | `pnpm --filter @budgen/web gen:api` | генерация клиента |
| `lint:web`, `typecheck:web`, `test:web` | `pnpm --filter @budgen/web lint\|typecheck\|test` | проверки фронтенда |
| `check` | `pnpm lint && pnpm typecheck && pnpm openapi:check && pnpm test && pnpm lint:web && pnpm typecheck:web && pnpm test:web` | существующие шаги без изменений + веб |

Граница изменения — `apps/web` плюс корень; единственное исключение — `apps/api/tests/test_scripts.py`: в списке `API_SCRIPTS` `"dev"` заменяется на `"dev:api"` (одна строка, см. Context). Тест требует, чтобы перечисленные скрипты состояли только из команд uv с `--locked`; `dev:api` соответствует. Тест `check` не меняется — его шаги `pnpm lint`, `pnpm typecheck`, `pnpm openapi:check`, `pnpm test` остаются на месте.

Почему без совместной команды: у API нет `package.json` (он не node-пакет), поэтому `pnpm -r --parallel` его не увидит, а `pnpm run "/^dev:/"` до pnpm 12.2 выполняет подходящие скрипты последовательно (в 10.34.6 — так); совместный запуск потребовал бы `concurrently` в корне и связал бы жизненные циклы частей (остановка одной глушит другую, общий поток логов). Раздельный запуск даёт независимые логи и перезапуски и не добавляет корневых зависимостей — так решил владелец продукта. Альтернатива «сделать `apps/api` node-пакетом» нарушает границу BE/FE.

Скрипты `apps/web`: `dev` = `pnpm gen:api && vite`; `build` = `pnpm gen:api && tsc --noEmit && vite build`; `typecheck` = `pnpm gen:api && tsc --noEmit`; `test` = `pnpm gen:api && vitest run`; `lint` = `eslint . --max-warnings 0 && prettier --check .`; `format` = `prettier --write .`; `gen:api` = `orval`. Отдельного watch-скрипта нет: режим наблюдения запускается как `pnpm --filter @budgen/web exec vitest`. Каждый потребитель клиента сам его генерирует, поэтому команда работает на свежей копии репозитория, а `pnpm check` всегда проверяет свежесгенерированный код; встроенная проверка `orval --outdated` (сравнение сгенерированного с тем, что на диске) не нужна — после регенерации сравнивать не с чем. При установке pnpm 10 блокирует скрипты сборки зависимостей: если вывод `pnpm install` перечисляет игнорируемые скрипты (например, `esbuild`), разрешаются только они через `onlyBuiltDependencies` в `pnpm-workspace.yaml`.

### 5. Генерация клиента: конфигурация Orval

`apps/web/orval.config.ts`:

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  budgen: {
    input: '../api/openapi.json',
    output: {
      target: 'src/shared/api/generated',
      schemas: 'src/shared/api/generated/model',
      client: 'react-query',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
      override: {
        mutator: { path: 'src/shared/api/mutator.ts', name: 'customInstance' },
        fetch: { forceSuccessResponse: true },
      },
    },
  },
});
```

- `client: 'react-query'`, `httpClient` — `fetch` (умолчание orval 8): клиент + хуки TanStack Query из одного контракта, без axios.
- Именование по `operationId`: `getHealth` → функция `getHealth`, хук `useGetHealth`, ключ `getGetHealthQueryKey`, опции `getGetHealthQueryOptions`, адрес `getGetHealthUrl`. Имя каждой функции зависит только от самой операции (требование `api-contract`), поэтому добавление маршрутов не переименовывает существующие хуки.
- Режим `tags-split`: каталог на тег OpenAPI и корневой `index.ts`; операции без тегов (сейчас все) попадают в `default/`. Код приложения импортирует функции из корневого `index.ts` каталога `shared/api/generated` и типы из `shared/api/generated/model` — если backend позже добавит теги, расположение файлов изменится, а импорты в приложении — нет.
- `clean: true` очищает каталоги вывода перед генерацией — устаревших файлов не остаётся; рукописный код там не хранится. `target` и `schemas` — каталоги без расширения файла: `clean` стирает всё содержимое этих путей, поэтому путь с расширением файла или совпадающий с каталогом рукописного кода недопустим (предохранитель — тест, задание 3.3).
- `forceSuccessResponse: true`: тип успешного ответа не смешивается с типами ошибок (`Promise<{ data: HealthResponse; status: 200 } & { headers: Headers }>`), ошибки приходят как исключения из точки отправки. Умолчание `includeHttpResponseReturnType: true` сохранено — с ним код статуса доступен в типе, а тип данных остаётся точным.
- Каталог `generated/` добавляется в `.gitignore`; ESLint и Prettier его игнорируют; `tsc` проверяет его вместе с приложением (генератор обязан давать код, проходящий strict).

Альтернативы: `includeHttpResponseReturnType: false` — короче доступ к данным, но тип каждой операции становится объединением успешного и ошибочных тел (`HealthResponse | HealthDegradedResponse`), хотя ошибки всегда бросаются; генерация из работающего сервиса — нужны Python и запуск API; хранение клиента в репозитории — конфликты слияния и ручные правки.

### 6. Точка отправки запросов и нормализация ошибок

Orval подставляет `customInstance` из `src/shared/api/mutator.ts` во все сгенерированные функции (сигнатура orval 8 для fetch: `(url: string, options: RequestInit) => Promise<T>`). Эскиз:

```ts
export class ApiError<T = unknown> extends Error {
  readonly kind: 'http' | 'network';
  readonly status: number | null; // null — сетевой сбой
  readonly body: T | undefined;   // разобранный JSON или текст
}
export type ErrorType<T> = ApiError<T>; // orval типизирует ошибки хуков через этот псевдоним

export const customInstance = async <T>(url: string, options: RequestInit = {}): Promise<T> => {
  const headers = new Headers(options.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  let response: Response;
  try {
    response = await fetch(url, { ...options, headers });
  } catch (cause) {
    if (isAbort(cause)) throw cause;
    throw new ApiError('network', null, undefined, { cause });
  }
  const body = await parseBody(response); // пустое тело (204, 5xx от прокси) — undefined; JSON по content-type, иначе текст
  if (!response.ok) throw new ApiError('http', response.status, body);
  return { data: body, status: response.status, headers: response.headers } as T;
};
```

- Экспорт `ErrorType<T>` из файла мутатора — соглашение orval для react-query: ошибки хука получают тип `ApiError<объединение тел ошибочных ответов операции>`; для `useGetHealth` это `ApiError<HealthDegradedResponse>`. Ручных типов API нет: тип ошибочного тела приходит из контракта.
- Пустое тело (в разработке так отвечает сервер разработки, когда API за прокси не запущен) даёт `body === undefined`; ошибка всё равно различается по коду статуса и попадает под общее правило.
- Отмена запроса (`AbortError`) пробрасывается как есть — это не ошибка для пользователя.
- Заголовок `Accept: application/json` оставлен осознанно: контракт объявляет только JSON-ответы, а заголовок — наблюдаемый признак того, что правила точки отправки действуют на каждую операцию (сценарий «Заголовок из точки отправки»); при появлении не-JSON-ответов его убирают в том же файле.
- `telegram-auth-fe` добавит в этот файл `Authorization: Bearer` — больше ничего менять не потребуется.
- `src/shared/api/errors.ts`: `getErrorMessage(error: unknown): string` — сетевой сбой и статус ≥ 500 → «Не удалось связаться с сервером. Попробуйте позже.»; прочее (4xx, неизвестная ошибка) → «Не удалось выполнить запрос. Попробуйте позже.». Сырые `error.message`, `detail` и стек наружу не передаются; конкретные тексты для 401/403/404 добавят изменения, которым они нужны.

Альтернативы: не бросать на не-2xx и возвращать тело (поведение orval по умолчанию) — статус теряется, а тип `data` становится объединением с ошибками; axios-мутатор — ещё одна зависимость ради интерцепторов, которые здесь заменяет одна функция.

### 7. Топология разработки: прокси Vite и относительные адреса

`vite.config.ts`: `server.port: 5173`, `strictPort: true` (занятый порт — ошибка, а не переход на 5174), `server.proxy['/api'] = { target, changeOrigin: true }`, где `target` — `process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:8000'` (адрес привязки API; `localhost` на macOS может резолвиться в `::1` и давать отказ в соединении; префикс без `VITE_` — значение не попадает в клиентский бандл). Приложение вызывает относительные `/api/...` (пути контракта, `servers` в контракте нет, базовый адрес в orval не задаётся).

Почему прокси, а не прямые вызовы `http://localhost:8000` + CORS (API по умолчанию разрешает `http://localhost:5173`): (1) в эксплуатации приложение и API предположительно на одном источнике за обратным прокси — относительные адреса работают там без конфигурации; (2) ошибка 500 без заголовков CORS выглядит в браузере как сетевой сбой — с прокси разработчик видит настоящий статус и тело; (3) из ежедневной работы исключаются preflight-запросы и настройка CORS. Это отклонение от брифа (§7 исходит из прямых вызовов и CORS по умолчанию) принято по решению оркестратора. Следствие для разработки: остановленный API приходит в браузер как ответ сервера разработки 5xx с пустым телом (Vite 8.4.4 отдаёт 502, `Content-Type: text/plain`), а не как сетевая ошибка; он обрабатывается общим правилом ошибок наравне с ответом 5xx от самого API. Другой адрес API при необходимости задаётся переменной `API_PROXY_TARGET`; прямые междоменные вызовы не настраиваются.

### 8. Инструменты качества: ESLint, Prettier, Vitest, `tsc`

- ESLint 10, flat config `apps/web/eslint.config.js`: `js.configs.recommended`, `typescript-eslint` `recommended`, `eslint-plugin-react-hooks` `configs.flat.recommended` (правила хуков без экспериментальных правил компилятора) для `**/*.{ts,tsx}`; игнорируются `dist`, `src/shared/api/generated`, `eslint.config.js`. Запрет обращения к сети — двумя правилами: `no-restricted-globals: ['error', 'fetch']` (обращение по имени: `fetch(…)`, `const f = fetch`) и `no-restricted-syntax` с селекторами `MemberExpression[property.name='fetch']` и `MemberExpression[property.type='Literal'][property.value='fetch']` (обращение через любой объект: `self.fetch`, `globalThis.fetch`, `window.fetch`, `window['fetch']`) — действует во всём коде, включая тесты; отдельный объект конфигурации снимает оба правила только для `src/shared/api/mutator.ts` — так «типы API не пишутся руками» проверяется линтером, а не просмотром. Сами правила закреплены тестом `src/test/eslint-config.test.ts` (`ESLint.lintText`: каждая форма обращения падает вне `mutator.ts` и проходит в нём). Без type-aware правил — не нужны `parserOptions.project` и отдельная конфигурация. `pnpm lint:web` запускает ESLint с `--max-warnings 0`: предупреждение (`exhaustive-deps` и другие) ломает проверку наравне с ошибкой.
- Форматирование — Prettier (`.prettierrc`: одинарные кавычки, ширина 100, как линтер Python, `tabWidth: 2` явно — чтобы результат не зависел от `.editorconfig`; `.prettierignore`: `dist`, `generated`), проверка входит в `pnpm lint` (как `ruff format --check` у API). Корневой `.editorconfig` дополняется секцией `[*.{html,css}]` с `indent_size = 2`: сейчас `index.html` и `styles.css` попадают под общий `[*] indent_size = 4` и расходятся с остальным веб-кодом. Выбор против Biome: orval форматирует сгенерированный код именно Prettier'ом (peer-зависимость) — один форматтер для рукописного и сгенерированного кода; Biome дал бы два форматтера или неформатированный сгенерированный код.
- Vitest + Testing Library + jsdom (`environment: 'jsdom'`, `globals: true` — с ним Testing Library подключает автоматический `cleanup` к глобальному `afterEach`; `setupFiles: ['src/test/setup.ts']` подключает `@testing-library/jest-dom/vitest` и заглушку `window.matchMedia`, которую ждут компоненты antd).
- `tsc --noEmit` проверяет приложение, тесты, конфигурацию и сгенерированный клиент.

### 9. Node 26 и `engines`

Корневой `package.json` получает `engines.node: "26.x"` (соответствует `.nvmrc` `26` и README). Строгий режим (`engine-strict=true` в `.npmrc`) не включается: этот флаг применяется ко всему дереву зависимостей, а Node 26 новый — устаревший диапазон `engines` в любой транзитивной зависимости заблокировал бы установку. Достаточно предупреждения pnpm, `.nvmrc` и собственного диапазона Node у Vite. `engines.pnpm` не дублируется — версию pnpm фиксирует `packageManager`.

### 10. Оболочка приложения

Провайдеры собираются в одном месте — `src/app/AppProviders.tsx` (экспортируемый `AppProviders({ queryClient, router, children })`), им пользуются и `src/main.tsx`, и тестовый помощник `renderApp`, поэтому тесты проходят через настоящую цепочку: `QueryClientProvider` → `ConfigProvider` (`locale={ruRU}` из `antd/locale/ru_RU`, тема) → antd `<App>` (контекст для `message`/`notification`) → роутер (`BrowserRouter` в приложении, `MemoryRouter` в тестах) → `RouteErrorBoundary` → содержимое; в `main.tsx` снаружи остаётся `StrictMode`, а `<Routes>` передаётся ребёнком. Умолчания запросов — `src/app/queryClient.ts`: один повтор и только когда он может помочь (сетевой сбой, ответ 5xx); ответ 4xx не повторяется (`shouldRetryRequest`).

Маршруты (`src/app/App.tsx`): макет `AppShell` с `<Outlet/>`; дочерние: `index` → `HomePage`, `accounts` → `AccountsPage` (заглушка), `*` → `NotFoundPage`. Страница 404 — внутри оболочки, чтобы навигация оставалась доступной; `NotFoundPage` — antd `Result` с заголовком «404», подписью «Страница не найдена» и кнопкой «На главную» (`useNavigate` в `/`); вместо встроенной иллюстрации antd — собственный значок, скрытый от вспомогательных технологий (в иллюстрации внутри SVG есть английский заголовок «No Found»); заголовок страницы для скринридеров — скрытый `h1`.

Заголовки: единственный `h1` на экране — заголовок страницы (`PageTitle`, класс `app-page-title` задаёт компактный мобильный размер); название приложения в шапке — обычный текст (`.app-brand`), а не заголовок. Значки antd (`aria-label` на английском) везде скрыты от вспомогательных технологий атрибутом `aria-hidden`.

Мобильная вёрстка: `index.html` — `lang="ru"`, `width=device-width, initial-scale=1, viewport-fit=cover`, фавикон `public/favicon.svg` (без него браузер запрашивает `/favicon.ico` и получает 404); токены antd — `colorPrimary: #0958d9` (тот же синий antd на тон темнее: 6.2:1 с белым вместо 4.1:1 у `#1677ff` — подпись активного пункта навигации 12 px проходит WCAG AA), `controlHeight: 44` (цель нажатия ≥ 44 px), `fontSize: 16` (iOS не масштабирует поле при фокусе), `borderRadius: 10`. Цвет активного пункта навигации не дублируется в CSS: `AppShell` читает токен через `theme.useToken()` и задаёт CSS-переменную `--app-nav-active-color`. Нижняя навигация фиксирована, `box-sizing: border-box` (отступы и рамка входят в высоту 56 px — реальная высота совпадает с зарезервированной) и учитывает `env(safe-area-inset-bottom/left/right)`; контент — нижним отступом высоты навигации. Компонента `TabBar` в antd 6.7.4 нет, поэтому навигация — `Flex` с двумя `NavLink` («Главная» с `HomeOutlined`, «Счета» с `WalletOutlined`), активный пункт — по `isActive` и классу; каждому пункту задан класс размера `app-nav__item` (минимум 44×44 px в `styles.css`). Уведомление с действием («Повторить»): на ширине до 575 px действие переносится под текст и растягивается на всю ширину (`.app-alert`, `.app-alert__actions`). Автоматически проверяются классы, значения свойств и арифметика по `styles.css`; реальное отсутствие горизонтальной прокрутки и сдвиг на вырезе — автопроверок в jsdom не имеет (вёрстка просмотрена в собранном приложении при 320, 360, 575 и 800 px).

`ErrorBoundary` — класс-компонент (в React 19 встроенной границы ошибок нет, а `errorElement` недоступен в декларативном режиме): antd `Result` «Что-то пошло не так» и кнопка «Обновить» (`location.reload()`). Граница оборачивает маршруты, а не провайдеры — при падении роутер и QueryClient остаются смонтированными. Необязательный проп `resetKey` сбрасывает упавшую границу при смене значения; `RouteErrorBoundary` передаёт в нём запись истории (`location.key`), поэтому Back/Forward и переход по навигации возвращают приложение к работе. Такая же граница стоит вокруг `<Outlet/>` в `AppShell`: упавшая страница заменяется запасной внутри `<main>`, а шапка и навигация остаются на месте.

### 11. Главная страница и правило ошибок

`HomePage` вызывает сгенерированный `useGetHealth` (с `refetchOnWindowFocus: false`: статус не меняется сам при каждом возвращении в приложение — обновляет кнопка «Повторить») и рисует состояния: `isPending` — `Spin` + «Проверяем связь с сервером…»; `data?.data?.status === 'ok'` — `Alert success` «API доступен»; ошибка с `status === 503` и `body.status === 'degraded'` — `Alert warning` «API отвечает, но база данных недоступна» + «Повторить»; прочая ошибка (ответ 5xx — с телом или пустой, как от сервера разработки при остановленном API; сетевая ошибка) — `Alert error` с текстом `getErrorMessage(error)` + «Повторить» (`refetch()`); ответ 2xx с телом, не соответствующим контракту (пустое, `null`, иное), — `Alert error` с явной константой `UNEXPECTED_RESPONSE_MESSAGE` + «Повторить» (обращение через `data?.data?.status` не падает на пустом теле). Проверка 503 — единственный особый случай: контракт объявляет его с осмысленным телом, поэтому «API жив, база недоступна» показывается отдельно от общего правила.

### 12. Тесты без ручных типов API

Граница мокирования — `fetch` (`vi.stubGlobal`/`vi.fn`), а не сгенерированный модуль: компонент → сгенерированный хук → реальный мутатор → замоканный `fetch`. Проверяется и адрес (`/api/health`, относительный), и заголовки, и обработка ошибок. Типы фикстур берутся из `shared/api/generated/model` (`HealthResponse`, `HealthDegradedResponse`), рукописных типов API нет. MSW не вводится — его обработчики были бы второй копией контракта. Тестовый `QueryClient` — с `retry: false`, остальные умолчания — из `queryClient.ts`; маршруты — через `MemoryRouter` с `initialEntries`. Рендер в тестах — через `renderApp` (`src/test/render.tsx`): настоящие провайдеры `AppProviders`, а `fetch` подменён заглушкой по умолчанию (сетевой сбой), если тест не поставил свою раньше, — настоящая сеть из тестов недоступна. `src/test/setup.ts`, кроме `matchMedia`, ставит заглушку `ResizeObserver` (нужна компонентам antd, следящим за размерами) и глобальный `afterEach(vi.unstubAllGlobals)`. Конфигурация закреплена тестами: `src/test/eslint-config.test.ts` (правила запрета `fetch`), `src/test/project-config.test.ts` (`vite.config.ts`: порт 5173, `strictPort`, прокси `/api`; игнорирование git для каталога генерации — через `git check-ignore --no-index`; отсутствие скрипта `dev` в корне; `--max-warnings 0`).

Набор тестов (по группам задач): `mutator.test.ts` (успех, 5xx, 5xx с пустым телом, 4xx, не-JSON, сетевой сбой, отмена, заголовок, относительный адрес), `client.test.ts` (`useGetHealth` существует, `getGetHealthUrl() === '/api/health'`, вызов идёт на `/api/health`), `orval-config.test.ts` (`target` и `schemas` — каталоги без расширения), `errors.test.ts` (тексты по статусам, отсутствие технических строк), `App.test.tsx` (русский язык и встроенные тексты компонентов, разделы, навигация, заглушка, 404, 404 → главная, структура заголовков, класс размера пунктов навигации, безопасные зоны и `border-box` навигации, цвет активного пункта из темы, фавикон), `AppCrash.test.tsx` (падение раздела: запасная страница внутри оболочки, навигация и Back/Forward восстанавливают приложение), `ErrorBoundary.test.tsx` (запасная страница, перезагрузка, сброс по `resetKey`), `HomePage.test.tsx` (загрузка, ok, degraded, сетевая ошибка, 500 с JSON, 500 с пустым телом, 502 с HTML, повтор, пустой ответ 200, перенос действия на узком экране, отсутствие перезапроса при возврате в окно), `queryClient.test.tsx` (политика повторов и число попыток с настоящими умолчаниями), `theme.test.ts` (контраст `colorPrimary`), `render.test.tsx` (помощник: локаль, тема, `QueryClient`, заглушка `fetch`).

## Risks / Trade-offs

- [Фактическая структура вывода Orval может отличаться от ожидаемой (`default/default.ts`, `model/`)] → задание 3.1 проверяет расположение и имена экспортов; при расхождении исправляются пути в design.md, решение не меняется.
- [Orval 8 по умолчанию оборачивает ответ в `{ data, status, headers }` — в коде пишется `data.data`] → точные типы успешного ответа перевешивают; при необходимости упрощается одной опцией.
- [Валидатор Orval 8 строже, чем в прошлых версиях, и может отклонить контракт FastAPI] → контракт стандартный (OpenAPI 3.1); при отказе — не отключать проверку молча, а исправить контракт на стороне API (`openapi:export`).
- [Сгенерированный каталог отсутствует после клонирования — IDE показывает ошибки импорта] → каждая команда-потребитель регенерирует клиент; в README сказано про `pnpm gen:api` после клонирования.
- [Прокси в разработке скрывает проблемы CORS другой прод-топологии] → если API и веб окажутся на разных источниках, понадобится `CORS_ORIGINS` на API и базовый адрес в мутаторе — открытым вопросом.
- [Прямые адреса SPA (`/accounts`) в эксплуатации отдают 404 без rewrite] → сервер разработки Vite делает fallback на `index.html` сам; для эксплуатации правило «все пути → `index.html`» относится к конфигурации деплоя и в это изменение не входит.
- [TypeScript 6.0 — переходный релиз, 7.0 меняет умолчания ещё раз] → все опции заданы явно; обновление — отдельное изменение.
- [antd 6 и React 19.3: предупреждения совместимости в консоли] → проверяются при реализации; при появлении — обновить патч-версии antd, не менять стек.

## Migration Plan

Миграции нет: `apps/web` создаётся с нуля, код и контракт `apps/api` не меняются; в `apps/api` правится одна строка в `tests/test_scripts.py` (`"dev"` → `"dev:api"` в `API_SCRIPTS`). Корневые скрипты API сохраняют содержание (прежняя команда `dev` переименована в `dev:api`). Откат — удаление `apps/web`, возврат корневых файлов и этой строки.

## Open Questions

- Прод-топология (общий источник за обратным прокси или разные источники с CORS) — влияет только на конфигурацию деплоя и `CORS_ORIGINS`, на это изменение не влияет.
- Переход на TypeScript 7 — после появления поддержки в typescript-eslint.
- Теги OpenAPI в контракте: если backend начнёт их проставлять, файлы клиента переедут из `default/` в каталоги тегов; импорты приложения через корневой `index.ts` не изменятся.
