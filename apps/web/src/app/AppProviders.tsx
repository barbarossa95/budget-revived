import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { App as AntdApp, ConfigProvider } from 'antd';
import ruRU from 'antd/locale/ru_RU';
import type { ReactNode } from 'react';
import { BrowserRouter, MemoryRouter, type InitialEntry } from 'react-router';

import { RouteErrorBoundary } from './RouteErrorBoundary';
import { AuthProvider } from './auth/AuthProvider';
import { theme } from './theme';

/**
 * Роутер приложения: с адресной строкой браузера (само приложение) или в памяти (тесты).
 * Записи тестового роутера — `InitialEntry` react-router (адрес с необязательным состоянием
 * маршрута): тест может открыть раздел с состоянием, с которым его открывает переход.
 */
export type AppRouter = { type: 'browser' } | { type: 'memory'; initialEntries?: InitialEntry[] };

interface AppProvidersProps {
  queryClient: QueryClient;
  router: AppRouter;
  children: ReactNode;
}

/**
 * Единственное место сборки провайдеров — им пользуются и `main.tsx`, и тестовый
 * помощник `renderApp`, поэтому тесты проходят через настоящую цепочку:
 * `QueryClientProvider` → `ConfigProvider` (русская локаль, тема) → контекст antd `App`
 * → роутер → `ErrorBoundary` → `AuthProvider` (состояние входа) → содержимое.
 *
 * Граница ошибок стоит внутри роутера: при падении роутер и `QueryClient` остаются
 * смонтированными, а смена адреса сбрасывает границу (см. `RouteErrorBoundary`).
 * Провайдер входа — внутри границы: ошибка его рендера ловится той же границей,
 * а `<Routes>` и защита маршрутов получают состояние входа.
 */
export function AppProviders({ queryClient, router, children }: AppProvidersProps) {
  const guarded = (
    <RouteErrorBoundary>
      <AuthProvider>{children}</AuthProvider>
    </RouteErrorBoundary>
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ConfigProvider locale={ruRU} theme={theme}>
        <AntdApp>
          {router.type === 'browser' ? (
            <BrowserRouter>{guarded}</BrowserRouter>
          ) : (
            <MemoryRouter initialEntries={router.initialEntries}>{guarded}</MemoryRouter>
          )}
        </AntdApp>
      </ConfigProvider>
    </QueryClientProvider>
  );
}
