import { getErrorMessage } from '../../shared/api/errors';
import { ApiError } from '../../shared/api/mutator';
import type { NoTokenCause } from './AuthProvider';

/*
 * Тексты экранов входа. Буквальные строки заданы спецификацией: приложение на русском,
 * технические строки (коды состояний, `detail` ответа, имена исключений) наружу не передаются.
 */

/** Текст сплэша входа (состояние «вход не завершён»). */
export const SIGNING_IN_MESSAGE = 'Выполняется вход…';

/** Скрытый заголовок сплэша входа и экрана «Вход». */
export const LOGIN_HEADING = 'Вход';

export const LOGIN_FAILED_HEADING = 'Не удалось войти';
export const RETRY_LABEL = 'Повторить';
export const LOGIN_ACTION_LABEL = 'Войти';

/** Экран «Вход» в Telegram после «Выйти». */
export const SIGNED_OUT_MESSAGE = 'Чтобы продолжить, войдите в аккаунт.';

/** Экран вне Telegram без флага разработки. */
export const TELEGRAM_REQUIRED_HEADING = 'Откройте приложение в Telegram';
export const TELEGRAM_REQUIRED_MESSAGE = 'Budgen Revived — это Mini App. Откройте его в Telegram.';

/** 401 и прочие 4xx от `POST /api/auth/telegram`: данные могли устареть уже через сутки после открытия Mini App. */
export const TELEGRAM_INIT_DATA_REJECTED_MESSAGE =
  'Данные входа Telegram недействительны или устарели. Закройте и откройте приложение заново.';

/** Сессия аннулирована ответом 401 уже после выполненного автоматического входа. */
export const SESSION_ENDED_MESSAGE = 'Сессия завершилась. Войдите заново.';

/** Ответ 4xx: клиент отправил то, что сервер не принимает, — повтор тем же запросом не поможет. */
const isClientError = (error: unknown): boolean =>
  error instanceof ApiError && error.kind === 'http' && error.status !== null && error.status < 500;

/**
 * Сообщение экрана «Не удалось войти» после отклонённого запроса входа по данным Telegram.
 *
 * Аннулированная сессия — «Сессия завершилась…»; ответ 4xx — данные Telegram отклонены;
 * сетевой сбой (в том числе истёкшее время ожидания) и ответ 5xx — общее сообщение об ошибке
 * (`getErrorMessage`); прочее — запасное сообщение. `detail` и код состояния не показываются.
 */
export const getLoginFailureMessage = (error: unknown, cause: NoTokenCause): string => {
  if (cause === 'session-ended') return SESSION_ENDED_MESSAGE;
  if (isClientError(error)) return TELEGRAM_INIT_DATA_REJECTED_MESSAGE;
  return getErrorMessage(error);
};
