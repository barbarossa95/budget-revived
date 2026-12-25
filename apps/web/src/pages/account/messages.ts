import {
  REQUEST_FAILED_MESSAGE,
  getErrorMessage,
  isApiError,
  isServerFailure,
} from '../../shared/api/errors';
import type { OperationResponse } from '../../shared/api/generated/model';
import { ACCOUNT_UNAVAILABLE_MESSAGE, type DialogFailure } from '../accounts/messages';

/*
 * Тексты экрана счёта и окна операции. Буквальные строки заданы спецификацией: приложение
 * на русском, технические строки (коды состояний, `detail` ответа, имена исключений) наружу
 * не передаются. Общие сообщения об ошибках запроса — из `shared/api/errors`; сообщение
 * о недоступном счёте — то же, что у раздела «Счета». Общие кнопки («Отмена», «Удалить»,
 * «Повторить») экран берёт из `pages/accounts/messages.ts` (`CANCEL_BUTTON`, `DELETE_BUTTON`,
 * `RETRY_LABEL`) — здесь они не повторяются. Подписи групп и кнопок перехода —
 * в `operationGroups.ts`.
 */

/** Определение счёта по адресу: пока ответ списка счетов не получен. */
export const ACCOUNT_LOADING_MESSAGE = 'Загружаем счёт…';

/**
 * Заголовок экрана, пока счёт не разрешён (загрузка, ошибка, «не найден»): `PageTitle` —
 * единственный h1. С найденным счётом заголовком становится его имя.
 */
export const ACCOUNT_TITLE = 'Счёт';

/** Счёта нет в ответе списка: неизвестен или недоступен пользователю — на экране одно и то же. */
export const ACCOUNT_NOT_FOUND_TITLE = 'Счёт не найден';
export const ACCOUNT_NOT_FOUND_HINT = 'Возможно, счёт удалён или доступ к нему закрыт.';

/** Ссылка над именем счёта — назад, к списку счетов. */
export const BACK_TO_ACCOUNTS = 'К счетам';

/** Подписи итогов счёта под его именем. */
export const BALANCE_LABEL = 'Баланс';
export const PROJECTED_LABEL = 'Прогноз';

/** Кнопка создания — одна и та же во всех состояниях найденного счёта. */
export const ADD_OPERATION_ACTION = 'Добавить операцию';

/** Список операций вкладки: пока ответ на первый запрос не получен. */
export const OPERATIONS_LOADING_MESSAGE = 'Загружаем операции…';

/** Пустая вкладка: сообщение и короткая подсказка — по группам. */
export const EMPTY_MESSAGES = {
  purchased: 'Купленных операций пока нет.',
  planned: 'Запланированных операций пока нет.',
  candidate: 'Кандидатов пока нет.',
} satisfies Record<OperationResponse['group'], string>;

export const EMPTY_HINTS = {
  purchased: 'Нажмите «Добавить операцию», чтобы внести первую.',
  planned: 'Планируйте покупки заранее — они войдут в прогноз.',
  candidate: 'Кандидаты не влияют на баланс и прогноз.',
} satisfies Record<OperationResponse['group'], string>;

/**
 * Скрытый префикс доступного имени кнопки изменения строки: за ним идёт содержимое кнопки —
 * сумма, описание и дата. Пробел в конце отделяет префикс от суммы.
 */
export const OPEN_OPERATION_PREFIX = 'Изменить операцию. ';
export const NO_DESCRIPTION_LABEL = 'Без описания';

/** Уведомление о сбое перехода над списком. */
export const TRANSITION_FAILED_TITLE = 'Не удалось перевести операцию';
/** Закрывает уведомление о сбое перехода, когда повтор не предлагается (404, 422). */
export const CLOSE_ACTION = 'Закрыть';

/** Заголовки окна — обычный текст (не элемент заголовка): единственный h1 остаётся на странице. */
export const CREATE_DIALOG_TITLE = 'Новая операция';
export const EDIT_DIALOG_TITLE = 'Изменение операции';
/** Текстовая опасная кнопка в виде изменения открывает подтверждение удаления. */
export const DELETE_OPERATION_ACTION = 'Удалить операцию';
/** Заголовок вида удаления совпадает с текстом кнопки, которая его открывает. */
export const DELETE_DIALOG_TITLE = DELETE_OPERATION_ACTION;
/** Текст подтверждения удаления. */
export const DELETE_OPERATION_CONFIRMATION = 'Удалить операцию?';

/** Поля формы. */
export const TYPE_LABEL = 'Тип';
/** Доступное имя переключателя типа: перекрывает английскую подпись библиотеки. */
export const TYPE_CONTROL_LABEL = 'Тип операции';
export const EXPENSE_LABEL = 'Расход';
export const INCOME_LABEL = 'Доход';
export const AMOUNT_LABEL = 'Сумма';
export const DESCRIPTION_LABEL = 'Описание';
export const DATE_LABEL = 'Дата';
/** С уточнением: `groupLabel` из `operationGroups.ts` — подпись самой группы («Куплено»…). */
export const GROUP_FIELD_LABEL = 'Группа';

/** Кнопки отправки формы. */
export const ADD_BUTTON = 'Добавить';
export const SAVE_BUTTON = 'Сохранить';

/** Сообщения правил полей: форма проверяет их до запроса. */
export const AMOUNT_INVALID_MESSAGE = 'Введите сумму — число с копейками, например 1234.56.';
export const AMOUNT_ZERO_MESSAGE = 'Сумма должна быть больше нуля.';
/** Число то же, что предел описания в контракте. */
export const DESCRIPTION_TOO_LONG_MESSAGE = 'Описание — не длиннее 255 символов.';
export const DATE_REQUIRED_MESSAGE = 'Введите дату.';
/** Тот же текст, что у сервера: правило проверяется на форме, запрос не отправляется. */
export const GROUP_DATE_REQUIRED_MESSAGE =
  'Операциям в группах «Куплено» и «Запланировано» нужна дата.';

/** Сообщения об отказе изменения операции — в окне, рядом с действием. */
export const OPERATION_REJECTED_MESSAGE = 'Проверьте поля операции.';
export const OPERATION_UNAVAILABLE_MESSAGE = 'Эта операция больше недоступна.';

/** Запрос, который экран отправил, когда ответ был отклонён. */
export type OperationAction = 'create' | 'update' | 'delete' | 'transition';

/**
 * Сообщение об отказе действия над операцией: текст и поведение кнопок — как у окон
 * раздела «Счета» (`DialogFailure`).
 */
export interface OperationFailure extends DialogFailure {
  /**
   * Отказ перехода с ответом 404 (операция исчезла) или 422 (её группа уже изменилась):
   * списки и итоги запрашиваются заново, на экране актуальные строки — повторять нечего.
   */
  refresh?: boolean;
}

/** Отказ перехода (404, 422): общее сообщение без «Повторить», списки обновляются. */
const refreshedTransitionFailure = (): OperationFailure => ({
  text: REQUEST_FAILED_MESSAGE,
  retry: false,
  final: false,
  refresh: true,
});

/**
 * Как показать отказ запроса создания, изменения, удаления или перехода операции.
 *
 * Сетевой сбой (в том числе истёкшее время ожидания) и ответ 5xx — общее сообщение
 * с «Повторить». Иначе — по действию: создание: 404 — счёт больше недоступен; изменение
 * и удаление: 404 — операция больше недоступна (отказ окончательный: отправка блокируется
 * до закрытия окна); создание и изменение: 422 — сервер не принял поля, исправляет их
 * пользователь; переход: 404 и 422 — операция исчезла либо её группа уже изменилась: общее
 * сообщение без «Повторить» и с обновлением списков (`refresh`). 401 — `null`: токен удаляет
 * точка отправки, экран вот-вот заменит экран входа. Прочее (403, 413, 422 удаления, иное
 * исключение) — запасное сообщение. Код состояния и `detail` наружу не передаются.
 */
export const getOperationFailure = (
  error: unknown,
  action: OperationAction,
): OperationFailure | null => {
  if (isApiError(error, 401)) return null;
  if (isApiError(error, 404)) {
    switch (action) {
      case 'create':
        return { text: ACCOUNT_UNAVAILABLE_MESSAGE, retry: false, final: true };
      case 'update':
      case 'delete':
        return { text: OPERATION_UNAVAILABLE_MESSAGE, retry: false, final: true };
      case 'transition':
        return refreshedTransitionFailure();
    }
  }
  if (isApiError(error, 422)) {
    switch (action) {
      case 'create':
      case 'update':
        return { text: OPERATION_REJECTED_MESSAGE, retry: false, final: false };
      case 'transition':
        return refreshedTransitionFailure();
      // Удаление: запасное сообщение — общим правилом ниже.
      case 'delete':
        break;
    }
  }
  // «Повторить» — только когда общего сообщения «нет связи» (признак из `shared/api/errors`).
  return { text: getErrorMessage(error), retry: isServerFailure(error), final: false };
};
