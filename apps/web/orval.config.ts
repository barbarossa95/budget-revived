import { defineConfig } from 'orval';

// Клиент API строится из зафиксированного контракта `apps/api/openapi.json` (Python и
// запущенный API не нужны). Сгенерированный код в git не хранится: его пересобирают
// команды `pnpm dev:web`, `pnpm build`, `pnpm typecheck:web`, `pnpm test:web` и общая `pnpm check`.
//
// `target` и `schemas` — каталоги без расширения файла: при `clean: true` Orval стирает
// их содержимое перед генерацией (предохранитель — `orval-config.test.ts`).
export default defineConfig({
  budgen: {
    input: '../api/openapi.json',
    output: {
      target: 'src/shared/api/generated',
      schemas: 'src/shared/api/generated/model',
      // Клиент + хуки TanStack Query; `httpClient` — `fetch` (умолчание orval 8), без axios.
      client: 'react-query',
      // Каталог на тег OpenAPI и корневой `index.ts`; операции без тегов — в `default/`.
      // Код приложения импортирует всё через корневой `index.ts`, поэтому появление
      // тегов в контракте не меняет импорты.
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
      override: {
        // Единая точка отправки запросов: заголовки, относительные адреса, ошибки.
        mutator: { path: 'src/shared/api/mutator.ts', name: 'customInstance' },
        // Успешный ответ не смешивается с типами ошибок: ошибки бросает точка отправки.
        fetch: { forceSuccessResponse: true },
      },
    },
  },
});
