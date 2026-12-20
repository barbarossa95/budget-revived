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
 * Общее сообщение об ошибке запроса для интерфейса.
 *
 * Сетевой сбой и ответ 5xx (в том числе пустой ответ сервера разработки, когда API
 * за прокси не запущен) — «нет связи с сервером»; прочее (4xx, неизвестное исключение) —
 * запасное сообщение. Сырые `message`, `detail` и стек наружу не передаются: технические
 * строки пользователю не показываются. Конкретные тексты для отдельных кодов (404, 422 формы
 * входа для разработки, 401 и 422 входа по данным Telegram) выбирают экраны через `isApiError`.
 */
export const getErrorMessage = (error: unknown): string => {
  if (error instanceof ApiError) {
    const isServerFailure =
      error.kind === 'network' || (error.status !== null && error.status >= 500);
    if (isServerFailure) return SERVER_UNREACHABLE_MESSAGE;
  }
  return REQUEST_FAILED_MESSAGE;
};
