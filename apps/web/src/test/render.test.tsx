import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { screen } from '@testing-library/react';
import { Empty, theme } from 'antd';
import type { Mock } from 'vitest';
import { useLocation } from 'react-router';

import { HomePage } from '../pages/HomePage';
import { SERVER_UNREACHABLE_MESSAGE } from '../shared/api/errors';
import { queryClientConfig } from '../app/queryClient';
import { createTestQueryClient, renderApp } from './render';

/** Читает контекст провайдеров: переданный `QueryClient` и токен темы. */
function ProvidersProbe({ expectedClient }: { expectedClient: unknown }) {
  const client = useQueryClient();
  const { token } = theme.useToken();
  return (
    <>
      <output aria-label="Клиент запросов">
        {client === expectedClient ? 'тот же клиент' : 'другой клиент'}
      </output>
      <output aria-label="Высота элемента управления">{token.controlHeight}</output>
    </>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

function Bomb(): never {
  throw new Error('взрыв при рендере');
}

const jsonResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const currentFetch = () => Reflect.get(globalThis, 'fetch') as Mock<typeof fetch>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('помощник renderApp: настоящая цепочка провайдеров приложения', () => {
  it('локаль ru_RU: встроенный текст antd — русский', () => {
    renderApp(<Empty />);

    expect(screen.getByText('Нет данных', { ignore: 'script, style, title' })).toBeInTheDocument();
    expect(screen.queryByText('No data')).not.toBeInTheDocument();
  });

  it('тема приложения: компонент видит токен controlHeight = 44', () => {
    renderApp(<ProvidersProbe expectedClient={null} />);

    expect(screen.getByRole('status', { name: 'Высота элемента управления' })).toHaveTextContent(
      '44',
    );
  });

  it('QueryClient: приложению передан клиент рендера с умолчаниями приложения, но без повторов', () => {
    const queryClient = createTestQueryClient();

    const view = renderApp(<ProvidersProbe expectedClient={queryClient} />, { queryClient });

    expect(view.queryClient).toBe(queryClient);
    expect(screen.getByRole('status', { name: 'Клиент запросов' })).toHaveTextContent(
      'тот же клиент',
    );
    expect(queryClient.getDefaultOptions().queries).toEqual({
      ...queryClientConfig.defaultOptions?.queries,
      retry: false,
    });
  });

  it('Свой QueryClient передаётся в приложение без изменений', () => {
    const queryClient = new QueryClient();

    renderApp(<ProvidersProbe expectedClient={queryClient} />, { queryClient });

    expect(screen.getByRole('status', { name: 'Клиент запросов' })).toHaveTextContent(
      'тот же клиент',
    );
    expect(queryClient.getDefaultOptions().queries).toBeUndefined();
  });

  it('роутер в памяти открывает заданный адрес', () => {
    renderApp(<LocationProbe />, { initialEntries: ['/accounts'] });

    expect(screen.getByRole('status', { name: 'Текущий адрес' })).toHaveTextContent('/accounts');
  });

  it('ошибку рендера содержимого ловит корневая граница ошибок из AppProviders', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    renderApp(<Bomb />);

    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Обновить' })).toBeInTheDocument();
  });
});

describe('помощник renderApp: сеть', () => {
  it('fetch подменён заглушкой по умолчанию: настоящая сеть не используется, запрос завершается сетевым сбоем', async () => {
    renderApp(<HomePage />);

    const fetchMock = currentFetch();
    expect(vi.isMockFunction(fetchMock)).toBe(true);
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/health');
  });

  it('заглушка, поставленная тестом до renderApp, сохраняется', async () => {
    const ownMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ status: 'ok', database: 'ok' }, 200));
    vi.stubGlobal('fetch', ownMock);

    renderApp(<HomePage />);

    expect(await screen.findByText('API доступен')).toBeInTheDocument();
    expect(currentFetch()).toBe(ownMock);
    expect(ownMock).toHaveBeenCalledTimes(1);
  });
});
