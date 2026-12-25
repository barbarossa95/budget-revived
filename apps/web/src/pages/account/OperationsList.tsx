import { Alert, Button, Empty, Spin } from 'antd';
import { useState, type ReactNode } from 'react';

import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON } from '../../app/feedback';
import { UNEXPECTED_RESPONSE_MESSAGE, getErrorMessage } from '../../shared/api/errors';
import type {
  AccountResponse,
  OperationResponse,
  OperationTransitionRequest,
} from '../../shared/api/generated/model';
import { RETRY_LABEL } from '../accounts/messages';
import { EMPTY_HINTS, EMPTY_MESSAGES, OPERATIONS_LOADING_MESSAGE } from './messages';
import type { OperationGroup } from './operationGroups';
import { OperationRow } from './OperationRow';
import { useAccountOperations } from './useOperations';

interface OperationsListProps {
  /** Найденный счёт: экран монтируется только для счёта из ответа списка, поэтому запрос адресован существующему счёту. */
  account: AccountResponse;
  /** Активная вкладка — параметр `group` запроса списка. */
  group: OperationGroup;
  /** Нажатие строки — изменение операции: `trigger` — сама кнопка строки (открывший элемент окна). */
  onEdit: (operation: OperationResponse, trigger: HTMLElement) => void;
  /** Уведомление над содержимым — сбой перехода в строке; `null` — уведомления нет. */
  notice?: ReactNode;
  /** Нажатие кнопки перехода в строке — операция и цель перехода; передаётся строкам. */
  onTransition?: (operation: OperationResponse, to: OperationTransitionRequest['to']) => void;
  /** Переход этой операции в полёте: кнопка перехода её строки недоступна и с индикатором. */
  isTransitionPending?: (operation: OperationResponse) => boolean;
  /**
   * Переход в полёте (любой операции): кнопки перехода всех строк недоступны — один переход
   * за раз.
   */
  transitionsBlocked?: boolean;
}

/**
 * Содержимое вкладки — список операций группы ответа
 * `GET /api/accounts/<id>/operations?group=<группа>`. Чистая презентация состояния запроса:
 *
 * | Условие | Содержимое |
 * | --- | --- |
 * | данных нет, запрос идёт | индикатор и «Загружаем операции…» |
 * | ошибка, данных нет | уведомление (`getErrorMessage`) и «Повторить» |
 * | данных нет, ответ не по контракту (не массив) | сообщение о нечитаемом ответе и «Повторить» |
 * | массив пуст | сообщение и подсказка пустой вкладки — по группе; сообщения об ошибке нет |
 * | массив не пуст | строки в порядке ответа сервера; при неудачном обновлении — ещё уведомление над списком |
 *
 * Клиент не сортирует, не фильтрует и не смешивает списки групп: порядок и состав знает
 * только сервер. У каждой вкладки своя запись кэша: пока ответ новой вкладки не получен,
 * показано состояние загрузки, а уже загруженная вкладка сразу показывает свои строки.
 * Ответ 401 ветки не имеет: токен удаляет точка отправки, экран заменяет защита маршрутов.
 * Показанные строки не исчезают на время обновления и не очищаются при его ошибке.
 */
export function OperationsList({
  account,
  group,
  onEdit,
  notice = null,
  onTransition,
  isTransitionPending,
  transitionsBlocked = false,
}: OperationsListProps) {
  const query = useAccountOperations(account.id, group);

  // Повтор после ошибки без данных: пока новый запрос в полёте, у результата запроса ошибки
  // уже нет (и данных нет — состояние «загрузка»), поэтому повторяемая ошибка запоминается
  // нажатием «Повторить»: уведомление остаётся с недоступной кнопкой и исчезает только
  // с успешным ответом. После успеха у запроса есть данные, и запомненная ошибка не применяется.
  // Ошибка запоминается вместе с вкладкой: на другой вкладке, пока та загружается, она не показывается.
  const [retriedFailure, setRetriedFailure] = useState<{
    group: OperationGroup;
    error: unknown;
  } | null>(null);
  const retrying = retriedFailure?.group === group ? retriedFailure : null;
  const failure: unknown =
    query.error ??
    (query.data === undefined && query.isFetching ? (retrying?.error ?? null) : null);

  const retry = (): void => {
    setRetriedFailure({ group, error: failure });
    void query.refetch();
  };

  const failureNotice = (text: string): ReactNode => (
    <Alert
      type="error"
      showIcon
      icon={ERROR_ALERT_ICON}
      title={text}
      action={
        // На время запроса кнопка недоступна (без индикатора: его значок подписан
        // по-английски для скринридеров).
        <Button onClick={retry} disabled={query.isFetching}>
          {RETRY_LABEL}
        </Button>
      }
      classNames={ALERT_CLASS_NAMES}
    />
  );

  let content: ReactNode;
  if (query.isPending && failure === null) {
    // Ответ ещё не получен: ни строк, ни пустого состояния, ни сообщения об ошибке.
    content = (
      <Spin description={OPERATIONS_LOADING_MESSAGE}>
        <div className="app-state-placeholder" />
      </Spin>
    );
  } else {
    const list = query.data?.data;
    if (!Array.isArray(list)) {
      // Ошибка без данных (кроме 401) — общее правило ошибок; иное непредвиденное сочетание
      // флагов (данных нет, ошибки нет) — тот же запасный текст, что у ответа не по контракту.
      content = failureNotice(
        failure !== null ? getErrorMessage(failure) : UNEXPECTED_RESPONSE_MESSAGE,
      );
    } else if (list.length === 0) {
      // Пустая вкладка: сообщение и подсказка; сообщения об ошибке в этом состоянии нет.
      content = (
        <Empty
          description={
            <>
              <div>{EMPTY_MESSAGES[group]}</div>
              <div>{EMPTY_HINTS[group]}</div>
            </>
          }
        />
      );
    } else {
      content = (
        <>
          {/* Неудачное обновление при показанных строках: строки остаются, уведомление — над ними. */}
          {failure !== null && failureNotice(getErrorMessage(failure))}
          <ul className="operation-list">
            {list.map((operation) => (
              <OperationRow
                key={operation.id}
                operation={operation}
                onEdit={onEdit}
                onTransition={onTransition}
                transitionPending={isTransitionPending?.(operation) ?? false}
                transitionsBlocked={transitionsBlocked}
              />
            ))}
          </ul>
        </>
      );
    }
  }

  // Уведомление (`notice`) — над содержимым в любом его состоянии: после сбоя перехода
  // обновлённая вкладка может оказаться пустой, а сообщение об отказе должно остаться на экране.
  return (
    <>
      {notice}
      {content}
    </>
  );
}
