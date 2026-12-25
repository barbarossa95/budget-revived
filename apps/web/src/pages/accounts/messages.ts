import { getErrorMessage, isApiError, isServerFailure } from '../../shared/api/errors';

/*
 * Тексты раздела «Счета». Буквальные строки заданы спецификацией: приложение на русском,
 * технические строки (коды состояний, `detail` ответа, имена исключений) наружу не передаются.
 * Общие сообщения об ошибках запроса берутся из `shared/api/errors` — один источник
 * с остальным приложением.
 */

/** Заголовок раздела — единственный h1 на экране. */
export const ACCOUNTS_TITLE = 'Счета';

/** Пока ответ на первый запрос списка не получен. */
export const LOADING_MESSAGE = 'Загружаем счета…';

export const EMPTY_MESSAGE = 'Счетов пока нет.';
export const EMPTY_HINT = 'Создайте первый счёт, чтобы начать учёт расходов.';

/** Кнопка создания — одна и та же в списке и в пустом состоянии. */
export const CREATE_ACTION = 'Создать счёт';

/** Метки роли счёта: владелец и участник с совместным доступом. */
export const OWNER_ROLE_LABEL = 'Ваш счёт';
export const MEMBER_ROLE_LABEL = 'Общий счёт';

/** Доступное имя действия в строке счёта включает имя счёта. */
export const renameActionLabel = (name: string): string => `Переименовать счёт «${name}»`;
export const deleteActionLabel = (name: string): string => `Удалить счёт «${name}»`;
/** Действие «Участники счёта» есть в строках обеих ролей — им открывается окно участников. */
export const membersActionLabel = (name: string): string => `Участники счёта «${name}»`;
/** Имя счёта в строке — ссылка на экран счёта (обе роли); доступное имя называет действие. */
export const openAccountLabel = (name: string): string => `Открыть счёт «${name}»`;

/**
 * Текст подтверждения удаления — обычная строка (не HTML): React вставляет её текстовым узлом,
 * поэтому кавычки и угловые скобки в имени счёта безопасны.
 */
export const deleteConfirmation = (name: string): string =>
  `Удалить счёт «${name}»? Это действие необратимо.`;

/** Заголовки окон. */
export const CREATE_DIALOG_TITLE = 'Новый счёт';
export const RENAME_DIALOG_TITLE = 'Переименовать счёт';
export const DELETE_DIALOG_TITLE = 'Удалить счёт';

/** Поле и кнопки окон. */
export const NAME_LABEL = 'Название';
export const CREATE_BUTTON = 'Создать';
export const SAVE_BUTTON = 'Сохранить';
export const CANCEL_BUTTON = 'Отмена';
export const DELETE_BUTTON = 'Удалить';
export const RETRY_LABEL = 'Повторить';
/** Общая кнопка закрытия окна и уведомлений раздела (окно участников, уведомление о присоединении). */
export const CLOSE_BUTTON = 'Закрыть';

/** Сообщения правила названия (задаются в `accountName.ts`). */
export const NAME_REQUIRED_MESSAGE = 'Введите название счёта.';
/** Число то же, что `ACCOUNT_NAME_MAX_LENGTH`. */
export const NAME_TOO_LONG_MESSAGE = 'Название — не длиннее 100 символов.';

/** Сообщения об отказе изменения счёта — в окне, рядом с действием. */
export const NAME_REJECTED_MESSAGE = 'Проверьте название счёта.';
export const ACCOUNT_UNAVAILABLE_MESSAGE = 'Этот счёт больше недоступен.';

/** Сообщение об ошибке изменения в окне: текст и поведение кнопок. */
export interface DialogFailure {
  text: string;
  /** Сбой устраняется повтором того же запроса (нет связи, 5xx): показать «Повторить». */
  retry: boolean;
  /** Отказ окончательный (счёт недоступен): изменять нечего — кнопка отправки недоступна. */
  final: boolean;
}

/** Метка роли счёта; для значения вне контракта метки нет. */
export const roleLabel = (role: string): string | null => {
  switch (role) {
    case 'owner':
      return OWNER_ROLE_LABEL;
    case 'member':
      return MEMBER_ROLE_LABEL;
    default:
      return null;
  }
};

/**
 * Как показать в окне отказ запроса создания, переименования или удаления.
 *
 * Сетевой сбой (в том числе истёкшее время ожидания) и ответ 5xx — общее сообщение
 * с «Повторить»; 422 — сервер не принял название, исправляет его пользователь;
 * 404 — счёт больше недоступен, отправка бессмысленна; 401 — `null`: раздел вот-вот
 * заменит экран входа, собственного сообщения у раздела нет. Прочее (403, 413, иное
 * исключение) — запасное сообщение. Код состояния и `detail` наружу не передаются.
 */
export const getAccountFailure = (error: unknown): DialogFailure | null => {
  if (isApiError(error, 401)) return null;
  if (isApiError(error, 422)) return { text: NAME_REJECTED_MESSAGE, retry: false, final: false };
  if (isApiError(error, 404))
    return { text: ACCOUNT_UNAVAILABLE_MESSAGE, retry: false, final: true };
  // «Повторить» — только когда общего сообщения «нет связи» (признак из `shared/api/errors`).
  return { text: getErrorMessage(error), retry: isServerFailure(error), final: false };
};
