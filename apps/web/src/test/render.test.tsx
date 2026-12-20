import { QueryClient, focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Empty, Modal, theme } from 'antd';
import { useState } from 'react';
import type { Mock } from 'vitest';
import { useLocation } from 'react-router';

import { HomePage } from '../pages/HomePage';
import { getGetMeQueryKey } from '../shared/api/generated';
import type { UserResponse } from '../shared/api/generated/model';
import { SERVER_UNREACHABLE_MESSAGE } from '../shared/api/errors';
import { useAuth } from '../app/auth/AuthProvider';
import { queryClientConfig } from '../app/queryClient';
import { SIGNED_IN_USER, createTestQueryClient, renderApp } from './render';

/** Читает контекст провайдеров: переданный `QueryClient` и токен темы (в том числе `motion`). */
function ProvidersProbe({ expectedClient }: { expectedClient: unknown }) {
  const client = useQueryClient();
  const { token } = theme.useToken();
  return (
    <>
      <output aria-label="Клиент запросов">
        {client === expectedClient ? 'тот же клиент' : 'другой клиент'}
      </output>
      <output aria-label="Высота элемента управления">{token.controlHeight}</output>
      <output aria-label="Движение">{String(token.motion)}</output>
    </>
  );
}

/** Окно antd, открываемое и закрываемое кнопками: проверяет синхронное закрытие в тестовой среде. */
function DialogProbe() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Открыть окно</button>
      <Modal
        open={open}
        destroyOnHidden
        closable={false}
        footer={null}
        onCancel={() => setOpen(false)}
      >
        <button onClick={() => setOpen(false)}>Закрыть</button>
      </Modal>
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

/** Читает состояние входа: печатает статус и имя пользователя. */
function AuthStateProbe() {
  const auth = useAuth();
  return <output aria-label="Состояние входа">{`${auth.status}:${auth.user?.name ?? '—'}`}</output>;
}

/** Обычный запрос без особых опций: обновляется при возврате в окно — доказывает, что механизм в тесте работает. */
function FocusProbe({ queryFn }: { queryFn: () => Promise<string> }) {
  useQuery({ queryKey: ['focus-probe'], queryFn });
  return null;
}

const jsonResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const currentFetch = () => Reflect.get(globalThis, 'fetch') as Mock<typeof fetch>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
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

  it('тестовая среда: движение antd выключено, окно закрывается синхронно', async () => {
    // Тема та же, что в приложении (controlHeight = 44), но `motion: false` — иначе в jsdom
    // переход antd не завершается и `Modal` остаётся в DOM после закрытия.
    renderApp(
      <>
        <ProvidersProbe expectedClient={null} />
        <DialogProbe />
      </>,
    );

    expect(screen.getByRole('status', { name: 'Высота элемента управления' })).toHaveTextContent(
      '44',
    );
    expect(screen.getByRole('status', { name: 'Движение' })).toHaveTextContent('false');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Открыть окно' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Закрыть' }));
    // Синхронно, без ожидания: анимации закрытия в тестовой среде нет.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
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
    // Умолчания мутаций (например, режим сети) тестовый клиент берёт у приложения без изменений.
    expect(queryClient.getDefaultOptions().mutations).toEqual(
      queryClientConfig.defaultOptions?.mutations,
    );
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

describe('помощник renderApp: сессия (signedIn)', () => {
  const authState = () => screen.getByRole('status', { name: 'Состояние входа' });

  it('без опции сессии нет: anonymous, токена нет, запросов к /api/me нет', () => {
    renderApp(<AuthStateProbe />);

    expect(authState()).toHaveTextContent('anonymous:—');
    expect(window.localStorage.getItem('budgen.access_token')).toBeNull();
    expect(currentFetch()).not.toHaveBeenCalled();
  });

  it('signedIn: true — синхронно authenticated и имя «Иван Петров», токен в localStorage, сеть не используется — в том числе после возврата в окно', async () => {
    const focusQuery = vi.fn().mockResolvedValue('ok');

    renderApp(
      <>
        <AuthStateProbe />
        <FocusProbe queryFn={focusQuery} />
      </>,
      { signedIn: true },
    );

    expect(authState()).toHaveTextContent('authenticated:Иван Петров');
    expect(window.localStorage.getItem('budgen.access_token')).toEqual(expect.any(String));
    await waitFor(() => expect(focusQuery).toHaveBeenCalledTimes(1));
    expect(currentFetch()).not.toHaveBeenCalled();

    // Пользователь ушёл из приложения и вернулся: обычный запрос обновляется…
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(focusQuery).toHaveBeenCalledTimes(2));
    // …а проверка сессии — нет: сессия создана без сети.
    expect(authState()).toHaveTextContent('authenticated:Иван Петров');
    expect(currentFetch()).not.toHaveBeenCalled();
  });

  it('signedIn: объект пользователя — показано имя этого пользователя', () => {
    const pyotr: UserResponse = {
      id: '2f1d0c3b-7a4e-4b5c-8d6e-9f0a1b2c3d4e',
      name: 'Пётр',
      telegram_id: 43,
    };

    renderApp(<AuthStateProbe />, { signedIn: pyotr });

    expect(authState()).toHaveTextContent('authenticated:Пётр');
    expect(currentFetch()).not.toHaveBeenCalled();
  });

  it('сессия создана без сети: ответ /api/me лежит в кэше и помечен свежим, прочие умолчания клиента не изменились', () => {
    const { queryClient } = renderApp(<AuthStateProbe />, { signedIn: true });

    expect(queryClient.getQueryState(getGetMeQueryKey())).toMatchObject({
      status: 'success',
      fetchStatus: 'idle',
      data: { data: SIGNED_IN_USER, status: 200 },
    });
    expect(queryClient.getQueryDefaults(getGetMeQueryKey())).toMatchObject({
      staleTime: Infinity,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
    });
    expect(queryClient.getDefaultOptions().queries).toEqual({
      ...queryClientConfig.defaultOptions?.queries,
      retry: false,
    });
  });
});
