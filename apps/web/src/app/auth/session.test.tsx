import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { memo } from 'react';

import { getGetMeQueryKey } from '../../shared/api/generated';
import { ApiError, REQUEST_TIMEOUT_MS } from '../../shared/api/mutator';
import { tokenStorage } from '../../shared/auth/tokenStorage';
import { initTelegramBridge } from '../../shared/telegram/telegramBridge';
import {
  IVAN,
  advanceTimers,
  emptyResponse,
  errorOutput,
  jsonResponse,
  renderAuth,
  shownStatuses,
  statusOutput,
  stubFetch,
  unauthorized,
  userOutput,
  waitStatus,
  waitUser,
} from '../../test/auth';
import { createTestQueryClient, renderApp } from '../../test/render';
import { AppProviders } from '../AppProviders';
import { useAuth } from './AuthProvider';

const storedToken = () => window.localStorage.getItem('budgen.access_token');

beforeEach(() => {
  vi.mocked(initTelegramBridge).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('состояние входа: восстановление сессии', () => {
  it('Без токена: статус anonymous, запросов к /api/me нет', () => {
    const fetchMock = stubFetch();

    const { latest } = renderAuth();

    expect(statusOutput()).toHaveTextContent('anonymous');
    expect(latest.auth).toMatchObject({
      status: 'anonymous',
      user: null,
      error: null,
      cause: 'startup',
      initData: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Токен при монтировании: сразу (синхронно) authenticating, после ответа 200 — authenticated с именем пользователя', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(jsonResponse(IVAN, 200));
    const { latest } = renderAuth();

    expect(statusOutput()).toHaveTextContent('authenticating');
    expect(latest.auth).toMatchObject({ status: 'authenticating', user: null });

    await waitUser();
    expect(statusOutput()).toHaveTextContent('authenticated');
    expect(latest.auth).toMatchObject({ status: 'authenticated', user: IVAN, error: null });

    // Холодный старт с токеном: единственный запрос — это GET /api/me, с заголовком.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/me');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer t1');
  });

  it('Ответ 401: ровно один запрос /api/me, ключ хранилища удалён, статус anonymous и нигде не unverified', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(unauthorized());

    const { latest, shown } = renderAuth();

    await waitStatus('anonymous');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/me');
    expect(storedToken()).toBeNull();
    expect(latest.auth).toMatchObject({ status: 'anonymous', user: null, error: null });
    expect(shownStatuses(shown, 'unverified')).toEqual([]);
  });

  it('Ответ 401 на /api/me даёт cause session-ended: сессия аннулирована, а не запущена без токена', async () => {
    tokenStorage.set('t1');
    stubFetch(unauthorized());

    const { latest } = renderAuth();

    await waitStatus('anonymous');

    expect(latest.auth).toMatchObject({ cause: 'session-ended', status: 'anonymous' });
  });

  it.each([
    ['ответ 500 без тела', () => emptyResponse(500), { kind: 'http', status: 500 }],
    ['сетевой сбой', () => new TypeError('Failed to fetch'), { kind: 'network', status: null }],
  ])(
    '%s: unverified, токен сохранён, error — ApiError с соответствующим видом',
    async (_name, outcome, expectedError) => {
      tokenStorage.set('t1');
      stubFetch(outcome());

      const { latest } = renderAuth();

      await waitStatus('unverified');

      expect(latest.auth).toMatchObject({ status: 'unverified', user: null });
      expect(latest.auth?.error).toBeInstanceOf(ApiError);
      expect(latest.auth?.error).toMatchObject(expectedError);
      expect(tokenStorage.get()).toBe('t1');
    },
  );

  it('retry() при unverified отправляет второй /api/me; при ответе 200 — authenticated', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(emptyResponse(500), jsonResponse(IVAN, 200));
    renderAuth();
    await waitStatus('unverified');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Повторить' }));

    await waitUser();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/me', '/api/me']);
  });

  it('Двойной вызов retry() в одном тике при unverified: один повторный /api/me, а не два', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(emptyResponse(500), 'hang');
    const { latest } = renderAuth();
    await waitStatus('unverified');

    // Два вызова до повторного рендера (двойной клик): оба видят замыкание одного рендера.
    act(() => {
      latest.auth?.retry();
      latest.auth?.retry();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/me', '/api/me']);
    expect(statusOutput()).toHaveTextContent('authenticating');
  });
});

describe('очистка кэша при потере токена', () => {
  it('Ответ 401: кэш очищен целиком, а не только /api/me', async () => {
    tokenStorage.set('t1');
    stubFetch(unauthorized());
    const { queryClient } = renderAuth();
    queryClient.setQueryData(['probe'], 'x');
    expect(queryClient.getQueryState(['probe'])).toBeDefined();

    await waitStatus('anonymous');

    expect(queryClient.getQueryState(['probe'])).toBeUndefined();
  });

  it('logout() из authenticated: удаляет токен, вызывает queryClient.clear() и даёт anonymous с cause signed-out', async () => {
    tokenStorage.set('t1');
    stubFetch(jsonResponse(IVAN, 200));
    const queryClient = createTestQueryClient();
    const clearSpy = vi.spyOn(queryClient, 'clear');
    const { latest } = renderAuth(queryClient);
    await waitUser();
    queryClient.setQueryData(['probe'], 'x');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Выйти' }));

    await waitStatus('anonymous');
    expect(latest.auth).toMatchObject({ status: 'anonymous', user: null, cause: 'signed-out' });
    expect(storedToken()).toBeNull();
    expect(clearSpy).toHaveBeenCalled();
    expect(queryClient.getQueryState(['probe'])).toBeUndefined();
  });
});

describe('фоновая перепроверка сессии при подтверждённой сессии', () => {
  const refetchMe = (queryClient: QueryClient) =>
    act(async () => {
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
    });

  it.each([
    ['ответом 500 без тела', () => emptyResponse(500)],
    ['сетевым сбоем', () => new TypeError('Failed to fetch')],
  ])(
    'Перепроверка завершается %s: статус остаётся authenticated, пользователь и токен сохранены, unverified не возникал',
    async (_name, outcome) => {
      tokenStorage.set('t1');
      const fetchMock = stubFetch(jsonResponse(IVAN, 200), outcome());
      const { queryClient, latest, shown } = renderAuth();
      await waitUser();
      expect(errorOutput()).toHaveTextContent('нет');

      await refetchMe(queryClient);

      await waitFor(() => expect(errorOutput()).not.toHaveTextContent('нет'));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(statusOutput()).toHaveTextContent('authenticated');
      expect(userOutput()).toHaveTextContent(IVAN.name);
      expect(latest.auth).toMatchObject({ status: 'authenticated', user: IVAN });
      expect(shownStatuses(shown, 'unverified')).toEqual([]);
      expect(tokenStorage.get()).toBe('t1');
    },
  );

  it('Перепроверка завершается ответом 401: токен удалён, статус anonymous с cause session-ended', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(jsonResponse(IVAN, 200), unauthorized());
    const { queryClient, latest } = renderAuth();
    await waitUser();

    await refetchMe(queryClient);

    await waitStatus('anonymous');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(storedToken()).toBeNull();
    expect(latest.auth).toMatchObject({ status: 'anonymous', user: null, cause: 'session-ended' });
  });
});

describe('предельное время проверки сессии', () => {
  it('GET /api/me без ответа 25 секунд, пока пользователь не получен: unverified, токен сохранён', async () => {
    vi.useFakeTimers();
    tokenStorage.set('t1');
    const fetchMock = stubFetch('hang');

    const { latest } = renderAuth();

    expect(statusOutput()).toHaveTextContent('authenticating');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await advanceTimers(REQUEST_TIMEOUT_MS - 1);
    expect(statusOutput()).toHaveTextContent('authenticating');

    await advanceTimers(1);
    // Ошибка уже в кэше; уведомление наблюдателя приходит следующим тиком диспетчера запросов.
    await advanceTimers(1);

    expect(statusOutput()).toHaveTextContent('unverified');
    expect(latest.auth?.error).toMatchObject({ kind: 'network', status: null, timedOut: true });
    expect(tokenStorage.get()).toBe('t1');
    // Автоматического повтора нет: одна попытка.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('мост Telegram', () => {
  it('initTelegramBridge вызван один раз за монтирование', () => {
    renderAuth();

    expect(initTelegramBridge).toHaveBeenCalledTimes(1);
  });
});

describe('значение контекста входа', () => {
  /** Потребитель, свёрнутый в memo: перерисовывается только при смене значения контекста. */
  const Consumer = memo(function Consumer({ renders }: { renders: string[] }) {
    const { status, cause } = useAuth();
    renders.push(`${status}/${cause}`);
    return null;
  });

  /** Обычный компонент рядом: перерисовывается при каждом рендере родителя. */
  function Sibling({ renders }: { renders: string[] }) {
    renders.push('render');
    return null;
  }

  const statuses = (renders: string[]) => renders.map((entry) => entry.split('/')[0]!);

  it('Одно и то же между сменами состояния: посторонний рендер провайдеров не перерисовывает потребителя', () => {
    const renders: string[] = [];
    const siblingRenders: string[] = [];
    const view = renderApp(
      <>
        <Consumer renders={renders} />
        <Sibling renders={siblingRenders} />
      </>,
    );
    expect(renders).toEqual(['anonymous/startup']);

    // Посторонний рендер: та же цепочка провайдеров и тот же клиент, состояние входа не менялось.
    const providers = () => (
      <AppProviders
        queryClient={view.queryClient}
        router={{ type: 'memory', initialEntries: ['/'] }}
      >
        <Consumer renders={renders} />
        <Sibling renders={siblingRenders} />
      </AppProviders>
    );
    view.rerender(providers());
    view.rerender(providers());

    // Дерево перерисовалось (видно по соседу), а значение контекста — тот же объект.
    expect(siblingRenders).toHaveLength(3);
    expect(renders).toEqual(['anonymous/startup']);
  });

  it('Меняется вместе с состоянием входа: потребитель видит только смены статуса', async () => {
    tokenStorage.set('t1');
    stubFetch(jsonResponse(IVAN, 200));
    const renders: string[] = [];

    renderApp(<Consumer renders={renders} />);

    await waitFor(() => expect(statuses(renders).at(-1)).toBe('authenticated'));
    // Промежуточные рендеры провайдера (запрос отправлен) значение не изменили.
    expect(statuses(renders)).toEqual(['authenticating', 'authenticated']);
  });
});
