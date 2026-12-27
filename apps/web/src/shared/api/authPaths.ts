/**
 * Эндпоинты входа: запросы к ним отправляются без заголовка `Authorization` — даже при
 * сохранённом токене, — а ответы 401 и 410 на них означают отказ во входе, а не конец
 * сессии, поэтому сохранённый токен они не удаляют. Остальные запросы токен получают
 * по умолчанию.
 *
 * Модуль не зависит от DOM: список сверяется с контрактом API в node-окружении
 * (`authPaths.test.ts`) — публичные операции контракта, кроме `/api/health`, — это ровно
 * эндпоинты входа.
 */
export const AUTH_PATHS: ReadonlySet<string> = new Set([
  '/api/auth/telegram',
  '/api/auth/telegram/poll',
  '/api/auth/dev',
]);

/** Относится ли адрес запроса к эндпоинту входа (сравнение по пути, строка запроса не мешает). */
export const isAuthPath = (url: string): boolean =>
  AUTH_PATHS.has(new URL(url, 'http://budgen.local').pathname);
