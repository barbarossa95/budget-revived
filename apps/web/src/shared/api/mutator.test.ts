import type { Mock } from 'vitest';

import { tokenStorage } from '../auth/tokenStorage';
import { ApiError, customInstance, REQUEST_TIMEOUT_MS } from './mutator';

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
    // В fetch передаётся сигнал собственного контроллера точки отправки (предельное время
    // ожидания), а сигнал вызывающего кода транслируется в него (проверено ниже).
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
    const headers = new Headers(init?.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-client')).toBe('web');
    expect(headers.get('accept')).toBe('application/json');
  });
});

// Заголовок авторизации из параметров вызова fetch.
const authorization = (init: RequestInit | undefined): string | null =>
  new Headers(init?.headers).get('authorization');

const hasAuthorization = (init: RequestInit | undefined): boolean =>
  new Headers(init?.headers).has('authorization');

describe('заголовок авторизации', () => {
  // Новый Response на каждый вызов: тело ответа можно прочитать только один раз.
  const okFetch = () =>
    stubFetch().mockImplementation(() => Promise.resolve(jsonResponse({ status: 'ok' }, 200)));

  it('При сохранённом токене запросы к API содержат Authorization: Bearer <токен>', async () => {
    tokenStorage.set('t1');
    const fetchMock = okFetch();

    await customInstance('/api/me');
    await customInstance('/api/health');
    await customInstance('/api/accounts?page=1');

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/me',
      '/api/health',
      '/api/accounts?page=1',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(authorization(init)).toBe('Bearer t1');
    }
  });

  it('Эндпоинты входа — без Authorization даже при сохранённом токене: создание запроса, опрос и заглушка', async () => {
    tokenStorage.set('t1');
    const fetchMock = okFetch();

    await customInstance('/api/auth/telegram', { method: 'POST' });
    await customInstance('/api/auth/telegram/poll', {
      method: 'POST',
      body: JSON.stringify({ login_token: 't', secret: 's' }),
    });
    await customInstance('/api/auth/dev', {
      method: 'POST',
      body: JSON.stringify({ telegram_id: 1 }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/telegram',
      '/api/auth/telegram/poll',
      '/api/auth/dev',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(hasAuthorization(init)).toBe(false);
    }
  });

  it('Без сохранённого токена ни один запрос не содержит Authorization', async () => {
    expect(tokenStorage.get()).toBeNull();
    const fetchMock = okFetch();

    await customInstance('/api/me');
    await customInstance('/api/health');
    await customInstance('/api/auth/telegram', { method: 'POST' });
    await customInstance('/api/auth/telegram/poll', { method: 'POST' });
    await customInstance('/api/auth/dev', { method: 'POST' });

    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (const [, init] of fetchMock.mock.calls) {
      expect(hasAuthorization(init)).toBe(false);
    }
  });

  it('Токен — только в заголовке: его нет ни в адресе, ни в теле запроса', async () => {
    tokenStorage.set('t1-secret');
    const fetchMock = okFetch();

    await customInstance('/api/me');
    await customInstance('/api/accounts', {
      method: 'POST',
      body: JSON.stringify({ name: 'Счёт' }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain('t1-secret');
      expect(String(init?.body ?? '')).not.toContain('t1-secret');
      expect(authorization(init)).toBe('Bearer t1-secret');
    }
  });

  it('Заголовок Authorization, заданный вызывающим кодом, не перезаписывается', async () => {
    tokenStorage.set('t1');
    const fetchMock = okFetch();

    await customInstance('/api/me', { headers: { Authorization: 'Bearer own-token' } });

    expect(authorization(fetchMock.mock.calls[0]?.[1])).toBe('Bearer own-token');
  });

  it('Заголовок Authorization вызывающего кода на эндпоинте входа тоже сохраняется', async () => {
    tokenStorage.set('t1');
    const fetchMock = okFetch();

    await customInstance('/api/auth/dev', {
      method: 'POST',
      headers: { authorization: 'Basic abc' },
    });

    expect(authorization(fetchMock.mock.calls[0]?.[1])).toBe('Basic abc');
  });
});

describe('отзыв токена при 401', () => {
  const unauthorized = () => jsonResponse({ detail: 'Недействительный токен' }, 401);

  const emptyResponse = (status: number) =>
    new Response(null, { status, headers: { 'content-type': 'text/plain' } });

  // Подписчики хранилища не должны переходить из теста в тест.
  const unsubscribers: Array<() => void> = [];
  const watch = () => {
    const listener = vi.fn();
    unsubscribers.push(tokenStorage.subscribe(listener));
    return listener;
  };
  afterEach(() => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    unsubscribers.length = 0;
  });

  it('401 на защищённый запрос: токен удалён, подписчик уведомлён, запрос отклонён ApiError 401', async () => {
    tokenStorage.set('t1');
    const listener = watch();
    stubFetch().mockImplementation(() => Promise.resolve(unauthorized()));

    const error = await rejection(customInstance('/api/me'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ name: 'ApiError', kind: 'http', status: 401 });
    expect(window.localStorage.getItem('budgen.access_token')).toBeNull();
    expect(tokenStorage.get()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('Поздний ответ: запрос ушёл с t1, сохранён t2 — 401 на запрос с t1 оставляет t2', async () => {
    tokenStorage.set('t1');
    let respond: (response: Response) => void = () => {};
    const fetchMock = stubFetch().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );

    const pending = rejection(customInstance('/api/me'));
    expect(authorization(fetchMock.mock.calls[0]?.[1])).toBe('Bearer t1');

    // За время ожидания ответа выполнен новый вход.
    tokenStorage.set('t2');
    respond(unauthorized());

    const error = await pending;

    expect(error).toMatchObject({ kind: 'http', status: 401 });
    expect(tokenStorage.get()).toBe('t2');
    expect(window.localStorage.getItem('budgen.access_token')).toBe('t2');
  });

  it.each([
    ['403 с телом', () => jsonResponse({ detail: 'Forbidden' }, 403)],
    ['404 с телом', () => jsonResponse({ detail: 'Not Found' }, 404)],
    ['500 с телом', () => jsonResponse({ detail: 'Internal Server Error' }, 500)],
    ['502 без тела', () => emptyResponse(502)],
    ['сетевой сбой', () => new TypeError('Failed to fetch')],
  ])('%s на /api/me токен не удаляет', async (_name, outcome) => {
    tokenStorage.set('t1');
    const listener = watch();
    const value = outcome();
    stubFetch().mockImplementation(() =>
      value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
    );

    const error = await rejection(customInstance('/api/me'));

    expect(error).toBeInstanceOf(ApiError);
    expect(tokenStorage.get()).toBe('t1');
    expect(listener).not.toHaveBeenCalled();
  });

  it.each(['/api/auth/telegram', '/api/auth/telegram/poll', '/api/auth/dev'])(
    '401 на %s сохранённый токен не удаляет',
    async (url) => {
      tokenStorage.set('t1');
      const fetchMock = stubFetch().mockImplementation(() => Promise.resolve(unauthorized()));

      const error = await rejection(customInstance(url, { method: 'POST' }));

      expect(error).toMatchObject({ kind: 'http', status: 401 });
      expect(hasAuthorization(fetchMock.mock.calls[0]?.[1])).toBe(false);
      expect(tokenStorage.get()).toBe('t1');
    },
  );

  it.each(['/api/auth/telegram/poll', '/api/me'])(
    '410 на %s сохранённый токен не удаляет: отзыв сессии — только ответ 401',
    async (url) => {
      tokenStorage.set('t1');
      const listener = watch();
      stubFetch().mockImplementation(() =>
        Promise.resolve(jsonResponse({ detail: 'Запрос на вход истёк или неизвестен' }, 410)),
      );

      const error = await rejection(customInstance(url, { method: 'POST' }));

      expect(error).toMatchObject({ kind: 'http', status: 410 });
      expect(tokenStorage.get()).toBe('t1');
      expect(listener).not.toHaveBeenCalled();
    },
  );

  it('401 без отправленного токена — ошибка как есть, ничего не удаляется', async () => {
    expect(tokenStorage.get()).toBeNull();
    const listener = watch();
    stubFetch().mockImplementation(() => Promise.resolve(unauthorized()));

    const error = await rejection(customInstance('/api/me'));

    expect(error).toMatchObject({ kind: 'http', status: 401 });
    expect(tokenStorage.get()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('предельное время ожидания ответа', () => {
  // Таймеры — фальшивые: предельное время наступает промотанием, а не через 25 реальных секунд.
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Заглушка без ответа: отклоняется причиной прерывания, только когда запрос прерван
   * по сигналу — как настоящий `fetch`, в том числе при заранее прерванном сигнале.
   */
  const hangingFetch = () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementation((_url, init) => {
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  const requestSignal = (fetchMock: Mock<typeof fetch>): AbortSignal | null =>
    fetchMock.mock.calls[0]?.[1]?.signal ?? null;

  it('Нет ответа 25 секунд: через 24 999 мс сигнал не прерван, через 25 000 мс — ApiError network без кода статуса', async () => {
    const fetchMock = hangingFetch();

    const pending = rejection(customInstance('/api/health'));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);

    expect(requestSignal(fetchMock)?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    const error = await pending;

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      name: 'ApiError',
      kind: 'network',
      status: null,
      body: undefined,
      timedOut: true,
    });
    // Наружу — не TimeoutError: техническая причина остаётся только в cause.
    expect((error as ApiError).cause).toMatchObject({ name: 'TimeoutError' });
    expect(requestSignal(fetchMock)?.aborted).toBe(true);
    // После завершения таймеров не осталось.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Обычный сетевой сбой и ответ 5xx — не истёкшее время: timedOut равно false', async () => {
    stubFetch().mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const network = await rejection(customInstance('/api/health'));
    expect(network).toMatchObject({ kind: 'network', status: null, timedOut: false });

    stubFetch().mockResolvedValueOnce(jsonResponse({ detail: 'Internal Server Error' }, 500));
    const server = await rejection(customInstance('/api/health'));
    expect(server).toMatchObject({ kind: 'http', status: 500, timedOut: false });
  });

  it('Ответ за 3 секунды: обычный результат, таймер снят и последующие запросы не затрагивает', async () => {
    stubFetch().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(jsonResponse({ status: 'ok' }, 200)), 3_000);
        }),
    );

    const pending = customInstance<Success>('/api/health');
    // Таймер заглушки и таймер предельного времени — других нет.
    expect(vi.getTimerCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(3_000);

    const result = await pending;
    expect(result).toMatchObject({ data: { status: 'ok' }, status: 200 });
    expect(vi.getTimerCount()).toBe(0);

    // Отложенное прерывание отменено: по истечении предельного времени ничего не происходит.
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Заголовки пришли, а тело не читается: через 25 секунд та же ошибка сетевого сбоя', async () => {
    const fetchMock = stubFetch().mockImplementation((_url, init) =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      } as Response),
    );

    const pending = rejection(customInstance('/api/health'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);

    const error = await pending;
    expect(error).toMatchObject({ kind: 'network', status: null, timedOut: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Отмена вызывающим кодом: отклонение с именем AbortError, не ApiError; таймер снят', async () => {
    const fetchMock = hangingFetch();
    const controller = new AbortController();

    const pending = rejection(customInstance('/api/health', { signal: controller.signal }));
    controller.abort();

    // `instanceof DOMException` в jsdom видит другой realm — имя проверяется текстом.
    const error = await pending;
    expect(error).not.toBeInstanceOf(ApiError);
    expect((error as { name: string }).name).toBe('AbortError');
    expect(requestSignal(fetchMock)?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Движок не учёл причину прерывания (отклоняет именем AbortError): истёкшее время — всё равно тайм-аут, а не отмена', async () => {
    // Так ведут себя движки, игнорирующие `abort(reason)`: причина прерывания теряется,
    // и без проверки `timedOut` тайм-аут был бы принят за отмену вызывающим кодом.
    const fetchMock = stubFetch().mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('The operation was aborted', 'AbortError')),
            { once: true },
          );
        }),
    );

    const pending = rejection(customInstance('/api/health'));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const error = await vi.advanceTimersByTimeAsync(1).then(() => pending);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'network', status: null, timedOut: true });
    // Техническая причина остаётся только в cause; на экран уходит общее сообщение.
    expect((error as ApiError).cause).toMatchObject({ name: 'AbortError' });
    expect(requestSignal(fetchMock)?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Сигнал вызывающего кода прерван заранее: запрос сразу отменяется, без ошибки для пользователя', async () => {
    const fetchMock = hangingFetch();
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(customInstance('/api/health', { signal: controller.signal }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestSignal(fetchMock)?.aborted).toBe(true);
    expect(error).not.toBeInstanceOf(ApiError);
    expect((error as { name: string }).name).toBe('AbortError');
    expect(vi.getTimerCount()).toBe(0);
  });
});
