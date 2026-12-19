import { ApiError, customInstance } from './mutator';

type Success = { data: unknown; status: number; headers: Headers };

const jsonResponse = (body: unknown, status: number, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

// Любое отклонение превращается в значение, чтобы проверить его форму.
const rejection = (promise: Promise<unknown>): Promise<unknown> =>
  promise.catch((error: unknown) => error);

const stubFetch = () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('точка отправки запросов', () => {
  it('Успешный ответ: возвращаются данные, статус 200 и заголовки', async () => {
    stubFetch().mockResolvedValue(
      jsonResponse({ status: 'ok', database: 'ok' }, 200, { 'x-request-id': 'request-1' }),
    );

    const result: Success = await customInstance<Success>('/api/health');

    expect(result.data).toEqual({ status: 'ok', database: 'ok' });
    expect(result.status).toBe(200);
    expect(result.headers).toBeInstanceOf(Headers);
    expect(result.headers.get('x-request-id')).toBe('request-1');
  });

  it('Нет содержимого (204): ответ без тела', async () => {
    stubFetch().mockResolvedValue(new Response(null, { status: 204 }));

    const result: Success = await customInstance<Success>('/api/items/1', { method: 'DELETE' });

    expect(result).toMatchObject({ data: undefined, status: 204 });
    expect(result.headers).toBeInstanceOf(Headers);
  });

  it('Ответ 5xx: ошибка с кодом 500 и разобранным телом', async () => {
    stubFetch().mockResolvedValue(
      jsonResponse({ detail: 'Internal Server Error' }, 500, { 'x-request-id': 'request-2' }),
    );

    const error = await rejection(customInstance('/api/health'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      name: 'ApiError',
      kind: 'http',
      status: 500,
      body: { detail: 'Internal Server Error' },
    });
  });

  it('Ответ 5xx без тела: 500 с пустым телом даёт код 500 и body === undefined', async () => {
    // Так отвечает сервер разработки, когда API за прокси не запущен.
    stubFetch().mockResolvedValue(
      new Response(null, { status: 500, headers: { 'content-type': 'text/plain' } }),
    );

    const error = await rejection(customInstance('/api/health'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'http', status: 500, body: undefined });
  });

  it('Плохой шлюз без тела: 502 с пустым телом даёт код 502 без падения при разборе', async () => {
    stubFetch().mockResolvedValue(
      new Response(null, { status: 502, headers: { 'content-type': 'text/plain' } }),
    );

    const error = await rejection(customInstance('/api/health'));

    expect(error).toMatchObject({ kind: 'http', status: 502, body: undefined });
  });

  it('Ответ 4xx: ошибка с кодом 404 и разобранным телом', async () => {
    stubFetch().mockResolvedValue(jsonResponse({ detail: 'Not Found' }, 404));

    const error = await rejection(customInstance('/api/nope'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'http', status: 404, body: { detail: 'Not Found' } });
  });

  it('Тело ошибки не в JSON: 502 с HTML даёт код 502 и текст тела', async () => {
    const html = '<!doctype html><html><body>502 Bad Gateway</body></html>';
    stubFetch().mockResolvedValue(
      new Response(html, { status: 502, headers: { 'content-type': 'text/html' } }),
    );

    const error = await rejection(customInstance('/api/health'));

    expect(error).toMatchObject({ kind: 'http', status: 502, body: html });
  });

  it('Тело объявлено как JSON, но не разбирается: отдаётся текстом, без падения', async () => {
    const broken = '{"detail": "об';
    stubFetch().mockResolvedValue(
      new Response(broken, { status: 500, headers: { 'content-type': 'application/json' } }),
    );

    const error = await rejection(customInstance('/api/health'));

    expect(error).toMatchObject({ kind: 'http', status: 500, body: broken });
  });

  it('Сетевой сбой: ответа нет — ошибка с признаком network и без кода статуса', async () => {
    stubFetch().mockRejectedValue(new TypeError('Failed to fetch'));

    const error = await rejection(customInstance('/api/health'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'network', status: null, body: undefined });
    expect((error as ApiError).cause).toBeInstanceOf(TypeError);
  });

  it('Обрыв при чтении тела — тоже сетевой сбой', async () => {
    stubFetch().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => Promise.reject(new TypeError('terminated')),
    } as Response);

    const error = await rejection(customInstance('/api/health'));

    expect(error).toMatchObject({ kind: 'network', status: null, body: undefined });
  });

  it('Отмена запроса: AbortError пробрасывается как есть', async () => {
    const abortError = new DOMException('The operation was aborted', 'AbortError');
    stubFetch().mockRejectedValue(abortError);

    await expect(customInstance('/api/health')).rejects.toBe(abortError);
  });

  it('Заголовок из точки отправки: запрос содержит Accept: application/json', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse({ status: 'ok' }, 200));

    await customInstance('/api/health');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
  });

  it('Собственный заголовок Accept вызывающего кода не заменяется', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse({ status: 'ok' }, 200));

    await customInstance('/api/health', { headers: { Accept: 'text/plain' } });

    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('accept')).toBe('text/plain');
  });

  it('Относительный адрес: /api/health передаётся в fetch без изменений', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse({ status: 'ok' }, 200));

    await customInstance('/api/health');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/health');
  });

  it('Параметры запроса передаются в fetch: метод, тело, заголовки и сигнал', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse({ status: 'ok' }, 200));
    const controller = new AbortController();

    await customInstance('/api/items', {
      method: 'POST',
      body: JSON.stringify({ name: 'Счёт' }),
      headers: { 'Content-Type': 'application/json', 'X-Client': 'web' },
      signal: controller.signal,
    });

    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ name: 'Счёт' }));
    expect(init?.signal).toBe(controller.signal);
    const headers = new Headers(init?.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-client')).toBe('web');
    expect(headers.get('accept')).toBe('application/json');
  });
});
