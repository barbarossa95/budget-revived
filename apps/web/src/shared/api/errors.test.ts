import type { HealthDegradedResponse } from './generated/model';
import {
  getErrorMessage,
  isApiError,
  REQUEST_FAILED_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
} from './errors';
import { ApiError, customInstance } from './mutator';

const degraded: HealthDegradedResponse = { status: 'degraded', database: 'unavailable' };

// Технические строки, которых не должно быть в пользовательском сообщении.
const TECHNICAL_FRAGMENTS = [
  'fetch',
  'error',
  'http',
  'typeerror',
  '<',
  '>',
  'internal server error',
  'not found',
  'bad gateway',
];

const expectNoTechnicalStrings = (message: string) => {
  const lowercased = message.toLowerCase();
  for (const fragment of TECHNICAL_FRAGMENTS) {
    expect(lowercased, `сообщение содержит «${fragment}»`).not.toContain(fragment);
  }
};

const rejection = (promise: Promise<unknown>): Promise<unknown> =>
  promise.catch((error: unknown) => error);

const html = '<!doctype html><html><head><title>502 Bad Gateway</title></head></html>';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('общее правило ошибок', () => {
  it('Сетевой сбой: «Не удалось связаться с сервером. Попробуйте позже.»', () => {
    const error = new ApiError('network', null, undefined, {
      cause: new TypeError('Failed to fetch'),
    });

    expect(getErrorMessage(error)).toBe(SERVER_UNREACHABLE_MESSAGE);
    expect(SERVER_UNREACHABLE_MESSAGE).toBe('Не удалось связаться с сервером. Попробуйте позже.');
    expectNoTechnicalStrings(getErrorMessage(error));
  });

  it('Внутренняя ошибка сервера: 500 с телом — общее сообщение без строки «Internal Server Error»', () => {
    const error = new ApiError('http', 500, { detail: 'Internal Server Error' });

    expect(getErrorMessage(error)).toBe(SERVER_UNREACHABLE_MESSAGE);
    expectNoTechnicalStrings(getErrorMessage(error));
  });

  it('API не запущен: 500 с пустым телом — общее сообщение', () => {
    expect(getErrorMessage(new ApiError('http', 500))).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it('Истёкшее время ожидания ответа: то же общее сообщение, без технических строк', () => {
    const error = new ApiError('network', null, undefined, {
      cause: new DOMException('Время ожидания ответа истекло', 'TimeoutError'),
      timedOut: true,
    });

    expect(getErrorMessage(error)).toBe(SERVER_UNREACHABLE_MESSAGE);
    expectNoTechnicalStrings(getErrorMessage(error));
  });

  it('Плохой шлюз: 502 с HTML — общее сообщение без фрагментов HTML', () => {
    const error = new ApiError('http', 502, html);

    expect(getErrorMessage(error)).toBe(SERVER_UNREACHABLE_MESSAGE);
    expectNoTechnicalStrings(getErrorMessage(error));
  });

  it('Плохой шлюз без тела: 502 с пустым телом — общее сообщение', () => {
    expect(getErrorMessage(new ApiError('http', 502))).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it('База данных недоступна: 503 — тоже ошибка сервера (страница разбирает этот случай отдельно)', () => {
    expect(getErrorMessage(new ApiError('http', 503, degraded))).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it('Ответ 4xx: 404 — запасное русское сообщение без строки «Not Found»', () => {
    const error = new ApiError('http', 404, { detail: 'Not Found' });

    expect(getErrorMessage(error)).toBe(REQUEST_FAILED_MESSAGE);
    expect(REQUEST_FAILED_MESSAGE).toBe('Не удалось выполнить запрос. Попробуйте позже.');
    expectNoTechnicalStrings(getErrorMessage(error));
  });

  it('Ответ 4xx с текстовым телом: 422 — запасное сообщение без тела', () => {
    const error = new ApiError(
      'http',
      422,
      '{"detail":[{"loc":["body","name"],"msg":"Field required"}]}',
    );

    expect(getErrorMessage(error)).toBe(REQUEST_FAILED_MESSAGE);
    expectNoTechnicalStrings(getErrorMessage(error));
  });

  it.each([
    [
      'ошибка с техническим текстом',
      new TypeError("Cannot read properties of undefined (reading 'x')"),
    ],
    ['обычная ошибка', new Error('boom')],
    ['строка', 'oops'],
    ['undefined', undefined],
    ['null', null],
    ['число', 42],
  ])('Постороннее исключение: %s — запасное русское сообщение', (_name, error) => {
    expect(getErrorMessage(error)).toBe(REQUEST_FAILED_MESSAGE);
    expectNoTechnicalStrings(getErrorMessage(error));
  });

  it('каждое сообщение — непустая русская строка', () => {
    for (const message of [SERVER_UNREACHABLE_MESSAGE, REQUEST_FAILED_MESSAGE]) {
      expect(message).toMatch(/^[А-Яа-яЁё ,.…]+$/);
    }
  });

  it('isApiError: ошибка — ответ API ровно с этим кодом состояния', () => {
    // Тело и его форма не важны — только вид ошибки и код.
    expect(isApiError(new ApiError('http', 404, { detail: 'Not Found' }), 404)).toBe(true);
    expect(isApiError(new ApiError('http', 404), 404)).toBe(true);
    expect(isApiError(new ApiError('http', 409), 409)).toBe(true);

    // Другой код состояния — не тот отказ.
    expect(isApiError(new ApiError('http', 404), 409)).toBe(false);
    expect(isApiError(new ApiError('http', 500), 404)).toBe(false);
    // Сетевой сбой кода не имеет — даже с истёкшим временем ожидания.
    expect(isApiError(new ApiError('network', null, undefined, { timedOut: true }), 404)).toBe(
      false,
    );
    expect(
      isApiError(new ApiError('network', null, undefined, { cause: new TypeError('x') }), 404),
    ).toBe(false);
  });

  it('isApiError: постороннее значение — не ответ API (в том числе похожая по тексту ошибка)', () => {
    expect(isApiError(new TypeError('Failed to fetch'), 404)).toBe(false);
    expect(isApiError(new Error('Сервер отклонил запрос (код 404).'), 404)).toBe(false);
    expect(isApiError({ kind: 'http', status: 404 }, 404)).toBe(false);
    expect(isApiError(undefined, 404)).toBe(false);
    expect(isApiError(null, 404)).toBe(false);
  });

  it('ошибки из точки отправки при замоканном fetch получают те же сообщения', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')),
    );
    const networkError = await rejection(customInstance('/api/health'));
    expect(getErrorMessage(networkError)).toBe(SERVER_UNREACHABLE_MESSAGE);

    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(html, { status: 502, headers: { 'content-type': 'text/html' } }),
        ),
    );
    const gatewayError = await rejection(customInstance('/api/health'));
    expect(getErrorMessage(gatewayError)).toBe(SERVER_UNREACHABLE_MESSAGE);

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ detail: 'Not Found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const notFound = await rejection(customInstance('/api/nope'));
    expect(getErrorMessage(notFound)).toBe(REQUEST_FAILED_MESSAGE);
  });
});
