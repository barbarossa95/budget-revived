import { ApiError } from './mutator';

export const SERVER_UNREACHABLE_MESSAGE = 'Не удалось связаться с сервером. Попробуйте позже.';
export const REQUEST_FAILED_MESSAGE = 'Не удалось выполнить запрос. Попробуйте позже.';

/** Ответ 200 получен, но не соответствует контракту (тело пусто или иное): прочитать данные нельзя. */
export const UNEXPECTED_RESPONSE_MESSAGE = 'Не удалось прочитать ответ сервера. Попробуйте позже.';

/**
 * Ошибка запроса — ответ API с заданным кодом состояния: так интерфейс узнаёт конкретный
 * отказ (404, 409…) и показывает свой текст вместо общего. Сетевой сбой кода не имеет.
 */
export const isApiError = (error: unknown, status: number): boolean =>
  error instanceof ApiError && error.kind === 'http' && error.status === status;

/**
 * «Нет связи с сервером»: сетевой сбой (кода нет, в том числе истёкшее время ожидания) или
 * ответ 5xx. Единый признак для общего сообщения (`getErrorMessage`) и для решений экранов
 * о том, поможет ли повтор того же запроса.
 */
export const isServerFailure = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.kind === 'network' || (error.status !== null && error.status >= 500));

/**
 * Общее сообщение об ошибке запроса для интерфейса.
 *
 * Сетевой сбой и ответ 5xx (в том числе пустой ответ сервера разработки, когда API
 * за прокси не запущен) — «нет связи с сервером» (`isServerFailure`); прочее (4xx, неизвестное
 * исключение) — запасное сообщение. Сырые `message`, `detail` и стек наружу не передаются:
 * технические строки пользователю не показываются. Конкретные тексты для отдельных кодов
 * (404 и 422 формы входа для разработки, 503 запроса на вход, 410 истёкшего запроса)
 * выбирают экраны через `isApiError`.
 */
export const getErrorMessage = (error: unknown): string =>
  isServerFailure(error) ? SERVER_UNREACHABLE_MESSAGE : REQUEST_FAILED_MESSAGE;
