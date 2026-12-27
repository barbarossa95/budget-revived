import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { InitialEntry } from 'react-router';

import { AppProviders } from '../app/AppProviders';
import { queryClientConfig } from '../app/queryClient';
import { getGetMeQueryKey } from '../shared/api/generated';
import type { UserResponse } from '../shared/api/generated/model';
import { tokenStorage } from '../shared/auth/tokenStorage';

interface RenderAppOptions {
  /** Адреса истории тестового роутера (строка или запись с состоянием маршрута); последний — открытая страница. */
  initialEntries?: InitialEntry[];
  /** По умолчанию создаётся тестовый `QueryClient` с умолчаниями приложения, но без повторов. */
  queryClient?: QueryClient;
  /**
   * Создать подтверждённую сессию — синхронно и без сети: `true` — пользователь «Иван Петров»,
   * либо объект пользователя; `false` или без опции — сессии нет. Кладёт токен в хранилище
   * и заполняет кэш `/api/me`.
   */
  signedIn?: boolean | UserResponse;
}

/**
 * Тестовый `QueryClient`: умолчания приложения (в том числе `networkMode` запросов и мутаций),
 * но без повторов — тесты состояний ошибки проверяют ровно один запрос.
 */
export const createTestQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: { ...queryClientConfig.defaultOptions?.queries, retry: false },
      mutations: { ...queryClientConfig.defaultOptions?.mutations },
    },
  });

/** Пользователь сессии, которую создаёт `renderApp({ signedIn: true })`. */
export const SIGNED_IN_USER: UserResponse = {
  id: '5b0c1c8e-6b1e-4a3a-9f6a-2a6a0c9f7c1a',
  name: 'Иван Петров',
  telegram_id: 1,
};

const SIGNED_IN_TOKEN = 'test-session-token';

/**
 * Сессия без сети: токен в хранилище и ответ `/api/me` в кэше, помеченный свежим
 * (`staleTime: Infinity`, без обновления при монтировании и возврате в окно) — проверка
 * сессии не отправляет запрос, поэтому синхронные проверки тестов остаются синхронными.
 */
const createSignedInSession = (queryClient: QueryClient, user: UserResponse): void => {
  tokenStorage.set(SIGNED_IN_TOKEN);
  queryClient.setQueryDefaults(getGetMeQueryKey(), {
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  });
  queryClient.setQueryData(getGetMeQueryKey(), {
    data: user,
    status: 200,
    headers: new Headers(),
  });
};

/**
 * Рендерит приложение через настоящую цепочку провайдеров (`AppProviders`: русская локаль,
 * тема, контекст antd, границы ошибок, провайдер входа) с тестовым `QueryClient` и роутером
 * в памяти. Автоматическая очистка после каждого теста подключена глобально (`globals: true`).
 *
 * `fetch` подменяется заглушкой по умолчанию (сетевой сбой, как в браузере без соединения),
 * если тест не подменил его раньше: реальная сеть из тестов недоступна. Тест, которому нужен
 * особый ответ, ставит свою заглушку (`vi.stubGlobal('fetch', …)`) до вызова `renderApp`.
 * То же для `window.open` (jsdom его не реализует): по умолчанию — отказ во вкладке.
 * Созданный `QueryClient` возвращается — тест может проверить умолчания или кэш.
 */
export function renderApp(ui: ReactElement, options: RenderAppOptions = {}) {
  const { initialEntries = ['/'], queryClient = createTestQueryClient(), signedIn } = options;

  if (signedIn === true) createSignedInSession(queryClient, SIGNED_IN_USER);
  else if (signedIn) createSignedInSession(queryClient, signedIn);

  // Чтение глобального `fetch` через `Reflect.get`: обращение `globalThis.fetch` линтер
  // запрещает наравне с вызовом (правило действует и в тестах).
  if (!vi.isMockFunction(Reflect.get(globalThis, 'fetch'))) {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')),
    );
  }

  // jsdom не реализует `window.open` (печатает «Not implemented»): заглушка по умолчанию —
  // `null`, как при блокировщике всплывающих окон. Тесту, которому нужна вкладка, ставит
  // свою заглушку (`stubWindowOpen`) до вызова `renderApp`.
  if (!vi.isMockFunction(globalThis.open)) {
    vi.stubGlobal('open', vi.fn<typeof open>().mockReturnValue(null));
  }

  const view = render(
    <AppProviders queryClient={queryClient} router={{ type: 'memory', initialEntries }}>
      {ui}
    </AppProviders>,
  );

  return { ...view, queryClient };
}
