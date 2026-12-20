import { QueryClient, onlineManager, useMutation, useQuery } from '@tanstack/react-query';
import { waitFor } from '@testing-library/react';
import { useEffect } from 'react';

import { renderApp } from '../test/render';
import { tokenStorage } from '../shared/auth/tokenStorage';
import { getGetMeQueryKey, useGetMe } from '../shared/api/generated';
import { ApiError, REQUEST_TIMEOUT_MS } from '../shared/api/mutator';
import { queryClientConfig, shouldRetryRequest } from './queryClient';

const httpError = (status: number) => new ApiError('http', status, { detail: 'ошибка' });

const networkError = () =>
  new ApiError('network', null, undefined, { cause: new TypeError('Failed to fetch') });

/** Ошибка истёкшего предельного времени ожидания — так отклоняется запрос после 25 секунд. */
const timeoutError = () =>
  new ApiError('network', null, undefined, {
    cause: new DOMException('Время ожидания ответа истекло', 'TimeoutError'),
    timedOut: true,
  });

describe('Политика повторов запросов', () => {
  it.each([400, 401, 403, 404, 409, 422])('Ответ %i: запрос не повторяется', (status) => {
    expect(shouldRetryRequest(0, httpError(status))).toBe(false);
    expect(shouldRetryRequest(1, httpError(status))).toBe(false);
  });

  it.each([500, 502, 503, 504])('Ответ %i: один повтор, затем остановка', (status) => {
    expect(shouldRetryRequest(0, httpError(status))).toBe(true);
    expect(shouldRetryRequest(1, httpError(status))).toBe(false);
    expect(shouldRetryRequest(2, httpError(status))).toBe(false);
  });

  it('Сетевой сбой: один повтор, затем остановка', () => {
    expect(shouldRetryRequest(0, networkError())).toBe(true);
    expect(shouldRetryRequest(1, networkError())).toBe(false);
  });

  it('Истёкшее время ожидания ответа: запрос не повторяется', () => {
    expect(shouldRetryRequest(0, timeoutError())).toBe(false);
    expect(shouldRetryRequest(1, timeoutError())).toBe(false);
  });

  it('Постороннее исключение: один повтор, затем остановка', () => {
    expect(shouldRetryRequest(0, new TypeError('boom'))).toBe(true);
    expect(shouldRetryRequest(1, new TypeError('boom'))).toBe(false);
  });

  it('Умолчания приложения: повтор выполняется по политике, а не фиксированное число раз', () => {
    expect(queryClientConfig.defaultOptions?.queries?.retry).toBe(shouldRetryRequest);
  });
});

/** Запрос, который всегда отклоняется заданной ошибкой; считает попытки через замоканную функцию. */
function AttemptsProbe({ queryFn }: { queryFn: () => Promise<unknown> }) {
  // `retryDelay: 0` — пауза перед повтором не влияет на проверку числа попыток.
  useQuery({ queryKey: ['attempts'], queryFn, retryDelay: 0 });
  return null;
}

/** Мутация, которая отправляется при монтировании и всегда отклоняется; считает вызовы через замоканную функцию. */
function AttemptsMutationProbe({ mutationFn }: { mutationFn: () => Promise<unknown> }) {
  const { mutate } = useMutation({ mutationKey: ['attempts-mutation'], mutationFn });
  useEffect(() => {
    mutate(undefined);
  }, [mutate]);
  return null;
}

/** Запрос текущего пользователя через настоящий сгенерированный хук и точку отправки. */
function MeProbe({ retryDelay }: { retryDelay?: number } = {}) {
  useGetMe({ query: retryDelay === undefined ? undefined : { retryDelay } });
  return null;
}

/** Рендерит запрос с настоящими умолчаниями приложения, который всегда отклоняется заданной ошибкой. */
const renderRejectingQuery = (error: Error) => {
  const queryFn = vi.fn().mockRejectedValue(error);
  const queryClient = new QueryClient(queryClientConfig);
  renderApp(<AttemptsProbe queryFn={queryFn} />, { queryClient });
  return { queryFn, queryClient };
};

const settle = (queryClient: QueryClient) =>
  waitFor(() => expect(queryClient.getQueryState(['attempts'])?.status).toBe('error'));

describe('Запросы с настоящими умолчаниями приложения', () => {
  it('Ответ 4xx (404): ровно одна попытка — второй запрос не отправляется', async () => {
    const { queryFn, queryClient } = renderRejectingQuery(httpError(404));

    await settle(queryClient);

    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('Ответ 5xx (500): две попытки — исходная и один повтор', async () => {
    const { queryFn, queryClient } = renderRejectingQuery(httpError(500));

    await settle(queryClient);

    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('Сетевой сбой: две попытки — исходная и один повтор', async () => {
    const { queryFn, queryClient } = renderRejectingQuery(networkError());

    await settle(queryClient);

    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('Истёкшее время ожидания: одна попытка — автоматического повтора нет', async () => {
    const { queryFn, queryClient } = renderRejectingQuery(timeoutError());

    await settle(queryClient);

    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});

describe('Режим сети: запросы не ждут появления сети', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it('Умолчания приложения: запросы и мутации выполняются и при navigator.onLine === false', () => {
    expect(queryClientConfig.defaultOptions?.queries?.networkMode).toBe('always');
    expect(queryClientConfig.defaultOptions?.mutations?.networkMode).toBe('always');
  });

  it('Вне сети запрос с настоящими умолчаниями приложения отправляется и завершается ошибкой, а не ждёт сети', async () => {
    onlineManager.setOnline(false);
    const { queryFn, queryClient } = renderRejectingQuery(networkError());

    await settle(queryClient);

    // Исходная попытка и один повтор — обе отправлены без ожидания сети.
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryState(['attempts'])?.fetchStatus).toBe('idle');
  });

  it('Вне сети мутация с настоящими умолчаниями приложения отправляется и завершается ошибкой, а не встаёт на паузу', async () => {
    onlineManager.setOnline(false);
    const mutationFn = vi.fn().mockRejectedValue(networkError());
    const queryClient = new QueryClient(queryClientConfig);
    renderApp(<AttemptsMutationProbe mutationFn={mutationFn} />, { queryClient });

    // Мутация дошла до ошибки (на паузе она осталась бы в status «pending»).
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe('error'),
    );

    expect(mutationFn).toHaveBeenCalledTimes(1);
  });

  it('Вне сети проверка сессии (GET /api/me) с настоящими умолчаниями завершается ошибкой сетевого сбоя, а не остаётся на паузе', async () => {
    onlineManager.setOnline(false);
    tokenStorage.set('t1');
    // Браузер вне сети отклоняет запрос сам — до предельного времени ожидания дело не доходит.
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient(queryClientConfig);
    renderApp(<MeProbe retryDelay={0} />, { queryClient });

    await waitFor(() =>
      expect(queryClient.getQueryState(getGetMeQueryKey())?.status).toBe('error'),
    );

    const state = queryClient.getQueryState(getGetMeQueryKey());
    expect(state?.fetchStatus).toBe('idle');
    expect(state?.error).toMatchObject({ kind: 'network', status: null });
    // Исходная попытка и один повтор — обе отправлены сразу.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('Истёкшее время ожидания: проверка сессии при «молчащем» API', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('Ровно одна попытка: через 25 секунд запрос завершается ошибкой и больше не повторяется', async () => {
    vi.useFakeTimers();
    tokenStorage.set('t1');
    // Заглушка без ответа: отклоняется причиной прерывания, когда запрос прерван по сигналу.
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient(queryClientConfig);
    renderApp(<MeProbe />, { queryClient });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/me');

    // Идёт первая (и единственная) попытка.
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(getGetMeQueryKey())?.fetchStatus).toBe('fetching');

    // Истёкло предельное время — ошибка сетевого сбоя с признаком истёкшего времени.
    await vi.advanceTimersByTimeAsync(1);
    const state = queryClient.getQueryState(getGetMeQueryKey());
    expect(state?.status).toBe('error');
    expect(state?.error).toMatchObject({ kind: 'network', status: null, timedOut: true });

    // Сколько бы времени ни прошло, второго запроса нет: худший случай — одна попытка 25 секунд.
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS * 4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
