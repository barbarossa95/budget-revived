import { ApiError } from './mutator';

export const SERVER_UNREACHABLE_MESSAGE = 'Не удалось связаться с сервером. Попробуйте позже.';
export const REQUEST_FAILED_MESSAGE = 'Не удалось выполнить запрос. Попробуйте позже.';

/**
 * Общее сообщение об ошибке запроса для интерфейса.
 *
 * Сетевой сбой и ответ 5xx (в том числе пустой ответ сервера разработки, когда API
 * за прокси не запущен) — «нет связи с сервером»; прочее (4xx, неизвестное исключение) —
 * запасное сообщение. Сырые `message`, `detail` и стек наружу не передаются: технические
 * строки пользователю не показываются. Конкретные тексты для 401/403/404 добавят изменения,
 * которым они нужны.
 */
export const getErrorMessage = (error: unknown): string => {
  if (error instanceof ApiError) {
    const isServerFailure =
      error.kind === 'network' || (error.status !== null && error.status >= 500);
    if (isServerFailure) return SERVER_UNREACHABLE_MESSAGE;
  }
  return REQUEST_FAILED_MESSAGE;
};
