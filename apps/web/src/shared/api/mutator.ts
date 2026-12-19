/**
 * Единая точка отправки запросов: сгенерированный клиент Orval передаёт сюда каждый
 * запрос, включая операции, которые появятся в контракте позже. Поэтому общие правила
 * действуют на все операции сразу: относительный адрес `/api/...` передаётся в `fetch`
 * без изменений, добавляется заголовок `Accept`, а любой неудачный запрос превращается
 * в `ApiError` — с кодом статуса и разобранным телом либо с признаком сетевого сбоя.
 *
 * Это единственный файл `src`, где линтер разрешает вызов `fetch`.
 */

/** Вид ошибки: `http` — сервер ответил кодом ошибки, `network` — ответа нет. */
export type ApiErrorKind = 'http' | 'network';

export class ApiError<T = unknown> extends Error {
  readonly kind: ApiErrorKind;
  /** Код статуса ответа; `null` — сетевой сбой (ответа нет). */
  readonly status: number | null;
  /** Разобранный JSON, текст тела или `undefined`, если тела нет. */
  readonly body: T | undefined;

  constructor(kind: ApiErrorKind, status: number | null, body?: T, options?: ErrorOptions) {
    super(
      kind === 'http' ? `Сервер отклонил запрос (код ${status}).` : 'Сервер не ответил.',
      options,
    );
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.body = body;
  }
}

/** Тип ошибок сгенерированных хуков: Orval типизирует им отклонённые запросы. */
export type ErrorType<T> = ApiError<T>;

const isAbortError = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && 'name' in cause && cause.name === 'AbortError';

/** Пустое тело (204, 5xx от сервера разработки) — `undefined`; JSON — по content-type, иначе текст. */
const parseBody = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (text === '') return undefined;
  const contentType = response.headers.get('content-type');
  if (contentType?.includes('json')) {
    try {
      return JSON.parse(text);
    } catch {
      // Тело объявлено как JSON, но не разбирается, — отдаём как текст, не падая.
      return text;
    }
  }
  return text;
};

export const customInstance = async <T>(url: string, options: RequestInit = {}): Promise<T> => {
  const headers = new Headers(options.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');

  let response: Response;
  let body: unknown;
  try {
    response = await fetch(url, { ...options, headers });
    body = await parseBody(response);
  } catch (cause) {
    // Отмена запроса — не ошибка для пользователя: пробрасываем как есть.
    if (isAbortError(cause)) throw cause;
    // Ответ не получен целиком (нет соединения, блокировка CORS, обрыв при чтении тела).
    throw new ApiError('network', null, undefined, { cause });
  }

  if (!response.ok) throw new ApiError('http', response.status, body);

  return { data: body, status: response.status, headers: response.headers } as T;
};
