import { Alert, Button } from 'antd';
import { useState, type ReactNode } from 'react';

import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON } from '../../app/feedback';
import { UNEXPECTED_RESPONSE_MESSAGE, getErrorMessage } from '../../shared/api/errors';
import type { AccountBalancesResponse, AccountResponse } from '../../shared/api/generated/model';
import { RETRY_LABEL } from '../accounts/messages';
import { BALANCE_LABEL, PROJECTED_LABEL } from './messages';
import { formatMoney } from './money';
import { useAccountBalances } from './useOperations';

/** Прочерк на месте цифры итога, пока читаемого ответа нет. */
export const BALANCE_PLACEHOLDER = '—';

/**
 * Ответ итогов по контракту — объект с двумя строками-суммами. Сгенерированный клиент
 * тело не проверяет: ответ 200 с пустым телом типизирован так же, но прочитать из него
 * нечего.
 */
const isBalances = (value: unknown): value is AccountBalancesResponse =>
  typeof value === 'object' &&
  value !== null &&
  'balance' in value &&
  'projected_balance' in value &&
  typeof value.balance === 'string' &&
  typeof value.projected_balance === 'string';

/** Одна цифра итога: подпись и под ней сумма сервера; `null` — прочерк. */
function BalanceFigure({ label, decimal }: { label: string; decimal: string | null }) {
  const negative = decimal !== null && decimal.startsWith('-');
  return (
    <div className="account-balance">
      <span className="account-balance__label">{label}</span>
      <span
        className={
          negative
            ? 'account-balance__value account-balance__value--negative'
            : 'account-balance__value'
        }
      >
        {decimal === null ? BALANCE_PLACEHOLDER : formatMoney(decimal)}
      </span>
    </div>
  );
}

/** Обе цифры под своими подписями; `null` — прочерк на месте цифры. */
function BalanceFigures({
  balance,
  projected,
}: {
  balance: string | null;
  projected: string | null;
}) {
  return (
    <div className="account-balances">
      <BalanceFigure label={BALANCE_LABEL} decimal={balance} />
      <BalanceFigure label={PROJECTED_LABEL} decimal={projected} />
    </div>
  );
}

interface AccountHeaderProps {
  /** Найденный счёт: экран монтируется только для счёта из ответа списка, поэтому запрос итогов адресован существующему счёту. */
  account: AccountResponse;
}

/**
 * Итоги счёта под его именем — «Баланс» и «Прогноз» ответа `GET /api/accounts/<id>/balances`.
 * Суммы считает сервер: клиент ничего не вычисляет, а только печатает строки ответа русским
 * форматом (`formatMoney`); отрицательное значение — со знаком «−» и красным цветом (знак
 * в тексте делает смысл независимым от цвета). Подписи и цифры — обычный текст, не заголовки:
 * единственный h1 экрана — имя счёта. Чистая презентация состояния запроса:
 *
 * | Условие | Содержимое |
 * | --- | --- |
 * | ответа ещё нет | прочерк на месте обеих цифр, сообщения об ошибке нет |
 * | ошибка, данных нет (кроме 401) | прочерки, под ними уведомление (`getErrorMessage`) и «Повторить» |
 * | данных нет, ответ не по контракту | прочерки, под ними сообщение о нечитаемом ответе и «Повторить» |
 * | ответ по контракту | цифры; при неудачном обновлении — ещё уведомление над ними |
 *
 * Ответ 401 ветки не имеет: токен удаляет точка отправки, экран заменяет защита маршрутов.
 * Показанные цифры не исчезают на время обновления и не очищаются при его ошибке.
 */
export function AccountHeader({ account }: AccountHeaderProps) {
  const query = useAccountBalances(account.id);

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
        <Button onClick={retry} disabled={query.fetchStatus === 'fetching'}>
          {RETRY_LABEL}
        </Button>
      }
      classNames={ALERT_CLASS_NAMES}
    />
  );

  // Прочерки на месте цифр: ответа ещё нет либо прочитать его нельзя.
  const placeholders = <BalanceFigures balance={null} projected={null} />;

  const balances = query.data?.data;
  if (isBalances(balances)) {
    // Неудачное обновление при показанных цифрах: цифры остаются, уведомление — над ними.
    return (
      <>
        {failure !== null && failureNotice(getErrorMessage(failure))}
        <BalanceFigures balance={balances.balance} projected={balances.projected_balance} />
      </>
    );
  }
  if (query.isPending && failure === null) {
    // Ответ ещё не получен: сообщения об ошибке нет.
    return placeholders;
  }
  // Ошибка без данных (кроме 401) — общее правило ошибок; ответ не по контракту и иное
  // непредвиденное сочетание флагов (данных нет, ошибки нет) — тот же запасный текст,
  // что у ответа не по контракту. Уведомление — под прочерками.
  return (
    <>
      {placeholders}
      {failureNotice(failure !== null ? getErrorMessage(failure) : UNEXPECTED_RESPONSE_MESSAGE)}
    </>
  );
}
