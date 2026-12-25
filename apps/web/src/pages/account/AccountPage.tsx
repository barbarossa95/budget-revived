import { Alert, Button, Spin } from 'antd';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';

import { PageTitle } from '../../app/PageTitle';
import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON } from '../../app/feedback';
import { UNEXPECTED_RESPONSE_MESSAGE, getErrorMessage } from '../../shared/api/errors';
import { RETRY_LABEL } from '../accounts/messages';
import { useAccounts } from '../accounts/useAccounts';
import { AccountScreen } from './AccountScreen';
import {
  ACCOUNT_LOADING_MESSAGE,
  ACCOUNT_NOT_FOUND_HINT,
  ACCOUNT_NOT_FOUND_TITLE,
  ACCOUNT_TITLE,
  BACK_TO_ACCOUNTS,
} from './messages';

/**
 * Экран счёта, пока счёт не найден (загрузка, ошибка, «не найден»): единственный `h1` —
 * заголовок состояния, под ним — содержимое. `id` заголовка тот же, что у имени найденного
 * счёта в `AccountScreen`: оба экрана никогда не показаны одновременно.
 */
function UnresolvedAccount({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-labelledby="account-title">
      <PageTitle id="account-title">{title}</PageTitle>
      {children}
    </section>
  );
}

/**
 * Маршрут `/accounts/<accountId>` — разрешение счёта по списку счетов (`useGetAccounts()`,
 * тот же запрос, что у раздела «Счета»: вход из списка показывает счёт сразу из кэша, прямая
 * ссылка — одним запросом). Чистая презентация состояния запроса:
 *
 * | Условие | Содержимое |
 * | --- | --- |
 * | данных нет, запрос идёт | «Счёт», индикатор и «Загружаем счёт…» |
 * | ошибка, данных нет | «Счёт», уведомление (`getErrorMessage`) и «Повторить» (`refetch`) |
 * | данных нет, ответ не по контракту (не массив) | «Счёт», сообщение о нечитаемом ответе и «Повторить» |
 * | массив есть, счёта в нём нет, а обновление при монтировании ещё идёт | «Счёт», индикатор и «Загружаем счёт…» (устаревший кэш) |
 * | массив есть, счёта с идентификатором из адреса в нём нет | «Счёт не найден», пояснение, ссылка «К счетам» |
 * | счёт найден | `<AccountScreen>` — итоги, вкладки, список, окно |
 *
 * Идентификатор из адреса не кодируется и не проверяется: счёта с негодным идентификатором
 * нет в ответе — «Счёт не найден». Ответ 401 ветки не имеет: токен удаляет точка отправки,
 * экран заменяет защита маршрутов.
 *
 * `AccountScreen` монтируется только для найденного счёта — запросы операций и итогов живут
 * в нём, поэтому для неизвестного счёта запросов нет. Счёт, исчезнувший из нового ответа
 * списка (доступ отозван), показывает тот же экран «Счёт не найден». Неудачное обновление
 * списка при найденном счёте экран не меняет: показан последний полученный список. Экран
 * монтируется с ключом счёта: при смене счёта по адресу компонент создаётся заново, и состояние
 * прежнего экрана (окно, уведомление о сбое перехода) не переходит на новый счёт.
 */
export function AccountPage() {
  // Адрес маршрута всегда содержит идентификатор счёта; пустая строка запасна для типизации параметра.
  const { accountId = '' } = useParams<{ accountId: string }>();
  const query = useAccounts();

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

  // Загрузка: ответа нет — идёт первый запрос, повтор после ошибки без данных или (ниже)
  // обновление устаревшего кэша, в котором счёта нет.
  const loading = (
    <UnresolvedAccount title={ACCOUNT_TITLE}>
      <Spin description={ACCOUNT_LOADING_MESSAGE}>
        <div className="app-state-placeholder" />
      </Spin>
    </UnresolvedAccount>
  );

  if (query.isPending && failure === null) {
    return loading;
  }

  const list = query.data?.data;
  if (!Array.isArray(list)) {
    // Ошибка без данных (кроме 401) — общее правило ошибок; иное непредвиденное сочетание
    // флагов (данных нет, ошибки нет) — тот же запасный текст, что у ответа не по контракту.
    return (
      <UnresolvedAccount title={ACCOUNT_TITLE}>
        {failureNotice(failure !== null ? getErrorMessage(failure) : UNEXPECTED_RESPONSE_MESSAGE)}
      </UnresolvedAccount>
    );
  }

  const account = list.find((item) => item.id === accountId);
  // Устаревший кэш: счёта в прежнем ответе нет, а обновление при монтировании ещё идёт —
  // показывается загрузка, а не «Счёт не найден» на время до ответа.
  if (account === undefined && query.isFetching && !query.isFetchedAfterMount) {
    return loading;
  }
  if (account === undefined) {
    return (
      <UnresolvedAccount title={ACCOUNT_NOT_FOUND_TITLE}>
        <p className="account-not-found">{ACCOUNT_NOT_FOUND_HINT}</p>
        <Link to="/accounts" className="account-back">
          {BACK_TO_ACCOUNTS}
        </Link>
      </UnresolvedAccount>
    );
  }

  return <AccountScreen key={account.id} account={account} />;
}
