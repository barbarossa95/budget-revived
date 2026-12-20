import { CloseCircleFilled } from '@ant-design/icons';
import { Alert, Button, Empty, Spin } from 'antd';
import { useState, type ReactNode } from 'react';

import { UNEXPECTED_RESPONSE_MESSAGE, getErrorMessage } from '../../shared/api/errors';
import type { AccountResponse } from '../../shared/api/generated/model';
import { AccountRow } from './AccountRow';
import { EMPTY_HINT, EMPTY_MESSAGE, LOADING_MESSAGE, RETRY_LABEL } from './messages';
import type { useAccounts } from './useAccounts';

/*
 * Значок antd подписан по-английски для скринридеров — скрыт; состояние названо текстом.
 * Классы уведомления — как на главной странице: перенос строк и действие во всю ширину
 * на узком экране.
 */
const ERROR_ALERT_ICON = <CloseCircleFilled aria-hidden />;
const ALERT_CLASS_NAMES = { root: 'app-alert', actions: 'app-alert__actions' } as const;

interface AccountsListProps {
  /** Результат запроса списка: раздел не хранит копий списка, все состояния выводятся из него. */
  query: ReturnType<typeof useAccounts>;
  /** Кнопка «Создать счёт» (с рефом для возврата фокуса) — один элемент во всех состояниях, кроме загрузки. */
  createButton: ReactNode;
  /** Действие переименования в строке счёта-владельца: `trigger` — сама кнопка действия. */
  onRename: (account: AccountResponse, trigger: HTMLElement) => void;
  /** Действие удаления в строке счёта-владельца: `trigger` — сама кнопка действия. */
  onDelete: (account: AccountResponse, trigger: HTMLElement) => void;
}

/**
 * Содержимое раздела «Счета» по состоянию запроса списка (чистая презентация):
 *
 * | Условие | Содержимое | Кнопка «Создать счёт» |
 * | --- | --- | --- |
 * | данных нет, запрос идёт | индикатор и «Загружаем счета…» | нет |
 * | ошибка, данных нет | уведомление об ошибке и «Повторить» | есть |
 * | данных нет, ответ не по контракту (не массив) | сообщение о нечитаемом ответе и «Повторить» | есть |
 * | массив пуст | «Счетов пока нет.» и приглашение создать первый счёт | есть |
 * | массив не пуст | строки; при неудачном обновлении — ещё уведомление над списком | есть |
 *
 * Ответ 401 ветки не имеет: токен удаляет точка отправки, экран заменяет защита маршрутов.
 * Показанные строки не исчезают на время обновления и не очищаются при его ошибке.
 */
export function AccountsList({ query, createButton, onRename, onDelete }: AccountsListProps) {
  // Повтор после ошибки без данных: пока новый запрос в полёте, у результата запроса ошибки
  // уже нет (и данных нет — состояние «загрузка»), поэтому повторяемая ошибка запоминается
  // нажатием «Повторить»: уведомление остаётся с недоступной кнопкой и исчезает только
  // с успешным ответом. После успеха у запроса есть данные, и запомненная ошибка не применяется.
  const [retriedFailure, setRetriedFailure] = useState<{ error: unknown } | null>(null);
  const failure: unknown =
    query.error ??
    (query.data === undefined && query.isFetching ? (retriedFailure?.error ?? null) : null);

  const retry = (): void => {
    setRetriedFailure({ error: failure });
    void query.refetch();
  };

  // «Повторить» — повторный запрос списка; на время запроса кнопка недоступна (без индикатора:
  // его значок подписан по-английски для скринридеров).
  const retryButton = (
    <Button onClick={retry} disabled={query.isFetching}>
      {RETRY_LABEL}
    </Button>
  );

  const failureNotice = (text: string): ReactNode => (
    <Alert
      type="error"
      showIcon
      icon={ERROR_ALERT_ICON}
      title={text}
      action={retryButton}
      classNames={ALERT_CLASS_NAMES}
    />
  );

  if (query.isPending && failure === null) {
    return (
      <Spin description={LOADING_MESSAGE}>
        <div className="app-state-placeholder" />
      </Spin>
    );
  }

  let content: ReactNode;
  const list = query.data?.data;
  if (!Array.isArray(list)) {
    // Ошибка без данных (кроме 401) — общее правило ошибок; иное непредвиденное сочетание
    // флагов (данных нет, ошибки нет) — тот же запасный текст, что у ответа не по контракту.
    content = failureNotice(
      failure !== null ? getErrorMessage(failure) : UNEXPECTED_RESPONSE_MESSAGE,
    );
  } else if (list.length === 0) {
    content = (
      <Empty
        description={
          <>
            <div>{EMPTY_MESSAGE}</div>
            <div>{EMPTY_HINT}</div>
          </>
        }
      />
    );
  } else {
    content = (
      <>
        {/* Неудачное обновление при показанных строках: строки остаются, уведомление — над ними. */}
        {failure !== null && failureNotice(getErrorMessage(failure))}
        <ul className="accounts-list">
          {list.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              onRename={onRename}
              onDelete={onDelete}
            />
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      {content}
      {createButton}
    </>
  );
}
