import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { App as AntdApp, ConfigProvider } from 'antd';
import ruRU from 'antd/locale/ru_RU';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import { theme } from '../app/theme';

interface RenderAppOptions {
  /** Адреса истории тестового роутера; последний — открытая страница. */
  initialEntries?: string[];
}

/**
 * Рендерит приложение с теми же провайдерами, что и в `main.tsx` (русская локаль, тема,
 * контекст antd), но с тестовым `QueryClient` без повторов и роутером в памяти.
 * Автоматическая очистка после каждого теста подключена глобально (`globals: true`).
 */
export function renderApp(ui: ReactElement, { initialEntries = ['/'] }: RenderAppOptions = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={queryClient}>
      <ConfigProvider locale={ruRU} theme={theme}>
        <AntdApp>
          <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
        </AntdApp>
      </ConfigProvider>
    </QueryClientProvider>,
  );
}
