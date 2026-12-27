import { ApiError } from '../../shared/api/mutator';
import {
  REQUEST_FAILED_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
  UNEXPECTED_RESPONSE_MESSAGE,
  isApiError,
  isServerFailure,
} from '../../shared/api/errors';

/*
 * Тексты экранов входа. Буквальные строки заданы спецификацией: приложение на русском,
 * технические строки (коды состояний, `detail` ответа, имена исключений) наружу не передаются.
 */

/** Текст сплэша входа (состояние «вход не завершён»). */
export const SIGNING_IN_MESSAGE = 'Выполняется вход…';

/** Заголовок экрана входа и сплэша входа. */
export const LOGIN_HEADING = 'Вход';

export const LOGIN_FAILED_HEADING = 'Не удалось войти';
export const RETRY_LABEL = 'Повторить';

/** Главное действие экрана входа: создаёт запрос на вход и открывает ссылку бота. */
export const LOGIN_ACTION_LABEL = 'Войти через Telegram';

/** Запрос создания в полёте: пустая вкладка уже открыта, ссылки ещё нет. */
export const OPENING_TELEGRAM_MESSAGE = 'Открываем Telegram…';

/** Ожидание подтверждения: пользователь нажимает «Начать» в Telegram. */
export const WAITING_FOR_TELEGRAM_MESSAGE =
  'Нажмите «Начать» в Telegram. Вход завершится автоматически.';

export const CANCEL_LOGIN_LABEL = 'Отмена';

/** Ссылка на случай, когда браузер не открыл вкладку со ссылкой входа. */
export const OPEN_TELEGRAM_LABEL = 'Открыть Telegram';

/** Местный срок ожидания истёк либо сервер ответил, что запроса больше нет. */
export const WAIT_EXPIRED_HEADING = 'Время ожидания истекло';
export const WAIT_EXPIRED_MESSAGE = 'Начните вход заново.';
export const RESTART_LOGIN_LABEL = 'Начать заново';

/** Сессия аннулирована ответом 401: токен удалён, показывается на экране входа. */
export const SESSION_ENDED_MESSAGE = 'Сессия завершилась. Войдите заново.';

/** 503 от `POST /api/auth/telegram`: бот пока не принимает сообщения. */
export const TELEGRAM_UNAVAILABLE_MESSAGE = 'Вход через Telegram недоступен. Попробуйте позже.';

/**
 * Сообщение экрана «Не удалось войти» после отклонённого запроса создания (`POST /api/auth/telegram`).
 *
 * 503 — вход временно недоступен (свой текст); сеть, 5xx и таймаут — общее сообщение об ошибке
 * (`isServerFailure`); прочие 4xx — ответ не по контракту; постороннее исключение — запасное
 * сообщение. `detail` и код состояния не показываются.
 */
export const getLoginFailureMessage = (error: unknown): string => {
  if (isApiError(error, 503)) return TELEGRAM_UNAVAILABLE_MESSAGE;
  if (isServerFailure(error)) return SERVER_UNREACHABLE_MESSAGE;
  if (error instanceof ApiError) return UNEXPECTED_RESPONSE_MESSAGE;
  return REQUEST_FAILED_MESSAGE;
};
