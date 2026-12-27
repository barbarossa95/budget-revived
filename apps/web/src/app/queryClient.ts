import type { QueryClientConfig } from '@tanstack/react-query';

import { ApiError } from '../shared/api/mutator';

/**
 * Повтор запроса: ровно один и только тогда, когда он может помочь, — при сетевом сбое
 * и ответе 5xx. Окончательны и не повторяются:
 * - ответ 4xx (401, 403, 404, 409, 422…): второй запрос лишь удвоил бы число безрезультатных
 *   обращений;
 * - истёкшее предельное время ожидания (`ApiError.timedOut`): сервер уже не ответил за
 *   `REQUEST_TIMEOUT_MS`, повтор лишь удвоил бы ожидание — проверка сессии при «молчащем»
 *   API занимает не дольше одной попытки.
 */
export const shouldRetryRequest = (failureCount: number, error: unknown): boolean =>
  failureCount < 1 &&
  !(
    error instanceof ApiError &&
    (error.timedOut || (error.kind === 'http' && (error.status ?? 0) < 500))
  );

/**
 * Умолчания `QueryClient` приложения; тестовый клиент берёт их же, но без повторов.
 *
 * `networkMode: 'always'` — запросы и мутации отправляются независимо от `navigator.onLine`.
 * Умолчание TanStack Query (`online`) при `navigator.onLine === false` не отправляет ничего:
 * запрос встаёт на паузу до «возвращения сети», мутация запроса на вход — тоже, и экран
 * входа остаётся в «Открываем Telegram…» без ошибки и без «Повторить» (предельное время
 * не начинает отсчёт — `fetch` не вызван). С `always` браузер сам отклоняет запрос
 * (`Failed to fetch`), точка отправки превращает это в `ApiError('network')` — общее русское
 * сообщение и «Повторить».
 */
export const queryClientConfig: QueryClientConfig = {
  defaultOptions: {
    queries: { retry: shouldRetryRequest, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
};
