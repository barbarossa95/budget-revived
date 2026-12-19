import { QueryClient, useQuery } from '@tanstack/react-query';
import { waitFor } from '@testing-library/react';

import { renderApp } from '../test/render';
import { ApiError } from '../shared/api/mutator';
import { queryClientConfig, shouldRetryRequest } from './queryClient';

const httpError = (status: number) => new ApiError('http', status, { detail: 'ошибка' });

const networkError = () =>
  new ApiError('network', null, undefined, { cause: new TypeError('Failed to fetch') });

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

describe('Запросы с настоящими умолчаниями приложения', () => {
  const renderRejectingQuery = (error: Error) => {
    const queryFn = vi.fn().mockRejectedValue(error);
    const queryClient = new QueryClient(queryClientConfig);
    renderApp(<AttemptsProbe queryFn={queryFn} />, { queryClient });
    return { queryFn, queryClient };
  };

  const settle = (queryClient: QueryClient) =>
    waitFor(() => expect(queryClient.getQueryState(['attempts'])?.status).toBe('error'));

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
});
