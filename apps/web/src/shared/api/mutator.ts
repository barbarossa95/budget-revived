/**
 * Единая точка отправки запросов: сгенерированный клиент Orval передаёт сюда каждый
 * запрос, включая операции, которые появятся в контракте позже. Поэтому общие правила
 * действуют на все операции сразу: относительный адрес `/api/...` передаётся в `fetch`
 * без изменений, добавляется заголовок `Accept`, сохранённый токен доступа отправляется
 * заголовком `Authorization: Bearer` на всём, кроме эндпоинтов входа, ответ 401 на прочие
 * запросы отзывает токен, ни один запрос не ждёт ответа дольше `REQUEST_TIMEOUT_MS`,
 * а любой неудачный запрос превращается в `ApiError` — с кодом статуса и разобранным телом
 * либо с признаком сетевого сбоя.
 *
 * Это единственный файл `src`, где линтер разрешает вызов `fetch`.
 */

import { tokenStorage } from '../auth/tokenStorage';
import { isAuthPath } from './authPaths';

/** Вид ошибки: `http` — сервер ответил кодом ошибки, `network` — ответа нет. */
export type ApiErrorKind = 'http' | 'network';

/** Параметры ошибки запроса. */
export interface ApiErrorOptions extends ErrorOptions {
  /** Ответ не пришёл за предельное время ожидания (`REQUEST_TIMEOUT_MS`). */
  timedOut?: boolean;
}

export class ApiError<T = unknown> extends Error {
  readonly kind: ApiErrorKind;
  /** Код статуса ответа; `null` — сетевой сбой (ответа нет). */
  readonly status: number | null;
  /** Разобранный JSON, текст тела или `undefined`, если тела нет. */
  readonly body: T | undefined;
  /**
   * Истёкло предельное время ожидания ответа. Разновидность сетевого сбоя (то же общее
   * сообщение), но такой запрос не повторяется автоматически: сервер уже не ответил
   * за `REQUEST_TIMEOUT_MS`, второй запрос лишь удвоил бы ожидание.
   */
  readonly timedOut: boolean;

  constructor(kind: ApiErrorKind, status: number | null, body?: T, options?: ApiErrorOptions) {
    super(
      kind === 'http' ? `Сервер отклонил запрос (код ${status}).` : 'Сервер не ответил.',
      options,
    );
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.body = body;
    this.timedOut = options?.timedOut === true;
  }
}

/** Тип ошибок сгенерированных хуков: Orval типизирует им отклонённые запросы. */
export type ErrorType<T> = ApiError<T>;

/**
 * Предельное время ожидания ответа на одну попытку запроса. Зависший запрос (сервер
 * «молчит») завершается ошибкой сетевого сбоя, поэтому экран входа или проверки сессии
 * не остаётся в «Выполняется вход…» навсегда.
 */
export const REQUEST_TIMEOUT_MS = 25_000;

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

  // Сохранённый токен получает каждый запрос, кроме запросов входа: они идут без него
  // даже при сохранённом токене. Заголовок, заданный вызывающим кодом, не трогаем.
  const authFree = isAuthPath(url);
  const token = authFree ? null : tokenStorage.get();
  if (token !== null && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  // Предельное время ожидания: собственные таймер и контроллер, а отмена вызывающего кода
  // (уход со страницы, `AbortController` TanStack Query) транслируется в тот же контроллер.
  // Свои таймер и контроллер вместо `AbortSignal.timeout()` / `AbortSignal.any()`: их таймер
  // не управляется фальшивыми таймерами тестов, а `AbortSignal.any()` отсутствует в WebKit
  // до iOS 17.4.
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', onCallerAbort, { once: true });
  if (options.signal?.aborted) controller.abort(options.signal.reason);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Время ожидания ответа истекло', 'TimeoutError'));
  }, REQUEST_TIMEOUT_MS);

  let response: Response;
  let body: unknown;
  try {
    // Сигнал действует и на чтение тела: зависшее тело тоже завершается ошибкой.
    response = await fetch(url, { ...options, headers, signal: controller.signal });
    body = await parseBody(response);
  } catch (cause) {
    if (timedOut) {
      // Истёкло предельное время — это тайм-аут, даже если движок отклонил запрос именем
      // `AbortError`, не учтя причину прерывания: отмена была бы не вызывающего кода, а наша.
      throw new ApiError('network', null, undefined, { cause, timedOut: true });
    }
    // Отмена запроса вызывающим кодом — не ошибка для пользователя: пробрасываем как есть.
    if (isAbortError(cause)) throw cause;
    // Ответ не получен целиком: нет соединения, блокировка CORS, обрыв при чтении тела.
    throw new ApiError('network', null, undefined, { cause });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onCallerAbort);
  }

  if (!response.ok) {
    // 401 вне эндпоинтов входа — токен, с которым ушёл запрос, недействителен: удаляем его,
    // пока он всё ещё сохранён. Поздний 401 на запрос со старым токеном не трогает токен,
    // записанный новым входом за время ожидания ответа.
    if (response.status === 401 && token !== null && tokenStorage.get() === token) {
      tokenStorage.clear();
    }
    throw new ApiError('http', response.status, body);
  }

  return { data: body, status: response.status, headers: response.headers } as T;
};
