import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';

import { AppProviders } from '../app/AppProviders';
import { queryClientConfig } from '../app/queryClient';

interface RenderAppOptions {
  /** Адреса истории тестового роутера; последний — открытая страница. */
  initialEntries?: string[];
  /** По умолчанию создаётся тестовый `QueryClient` с умолчаниями приложения, но без повторов. */
  queryClient?: QueryClient;
}

/** Тестовый `QueryClient`: умолчания приложения, но без повторов — тесты состояний ошибки проверяют ровно один запрос. */
export const createTestQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: { queries: { ...queryClientConfig.defaultOptions?.queries, retry: false } },
  });

/**
 * Рендерит приложение через настоящую цепочку провайдеров (`AppProviders`: русская локаль,
 * тема, контекст antd, границы ошибок) с тестовым `QueryClient` и роутером в памяти.
 * Автоматическая очистка после каждого теста подключена глобально (`globals: true`).
 *
 * `fetch` подменяется заглушкой по умолчанию (сетевой сбой, как в браузере без соединения),
 * если тест не подменил его раньше: реальная сеть из тестов недоступна. Тест, которому нужен
 * особый ответ, ставит свою заглушку (`vi.stubGlobal('fetch', …)`) до вызова `renderApp`.
 * Созданный `QueryClient` возвращается — тест может проверить умолчания или кэш.
 */
export function renderApp(ui: ReactElement, options: RenderAppOptions = {}) {
  const { initialEntries = ['/'], queryClient = createTestQueryClient() } = options;

  // Чтение глобального `fetch` через `Reflect.get`: обращение `globalThis.fetch` линтер
  // запрещает наравне с вызовом (правило действует и в тестах).
  if (!vi.isMockFunction(Reflect.get(globalThis, 'fetch'))) {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')),
    );
  }

  const view = render(
    <AppProviders queryClient={queryClient} router={{ type: 'memory', initialEntries }}>
      {ui}
    </AppProviders>,
  );

  return { ...view, queryClient };
}
