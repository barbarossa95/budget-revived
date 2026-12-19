import { getGetHealthQueryKey, getGetHealthUrl, getHealth, useGetHealth } from './generated';
import type { HealthResponse } from './generated/model';

const healthy: HealthResponse = { status: 'ok', database: 'ok' };

const stubFetch = () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('сгенерированный клиент', () => {
  it('хук и функции именуются по operationId', () => {
    expect(typeof useGetHealth).toBe('function');
    expect(typeof getHealth).toBe('function');
    expect(getGetHealthQueryKey()).toEqual(['/api/health']);
  });

  it('адрес запроса — относительный путь из контракта', () => {
    expect(getGetHealthUrl()).toBe('/api/health');
  });

  it('вызов getHealth() выполняет GET /api/health через точку отправки', async () => {
    const responseHeaders = new Headers({
      'content-type': 'application/json',
      'x-request-id': 'r-1',
    });
    const fetchMock = stubFetch().mockResolvedValue(
      new Response(JSON.stringify(healthy), { status: 200, headers: responseHeaders }),
    );

    const result = await getHealth();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/health');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
    expect(result.data).toEqual<HealthResponse>({ status: 'ok', database: 'ok' });
    expect(result.status).toBe(200);
    expect(result.headers.get('x-request-id')).toBe('r-1');
  });

  it('ошибка запроса приходит объектом ApiError из точки отправки', async () => {
    stubFetch().mockResolvedValue(
      new Response(JSON.stringify({ status: 'degraded', database: 'unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const error: unknown = await getHealth().catch((reason: unknown) => reason);

    expect(error).toMatchObject({ name: 'ApiError', kind: 'http', status: 503 });
  });
});
