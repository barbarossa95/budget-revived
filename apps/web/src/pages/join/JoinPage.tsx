import { Button, Result, Spin } from 'antd';
import type { ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';

import { PageTitle } from '../../app/PageTitle';
import { RETRY_LABEL } from '../accounts/messages';
import {
  INVALID_LINK_MESSAGE,
  INVALID_LINK_TITLE,
  JOIN_FAILED_TITLE,
  JOIN_TITLE,
  JOINING_MESSAGE,
  OWN_ACCOUNT_MESSAGE,
  OWN_ACCOUNT_TITLE,
  TO_ACCOUNTS_ACTION,
} from './messages';
import { useInviteJoin } from './useInviteJoin';

/**
 * Экран присоединения по ссылке `/join/<token>`: единственный `h1` — «Присоединение к счёту»,
 * пока запрос идёт — «Присоединяемся к счёту…», исходы — antd `Result` без иллюстрации
 * (встроенные подписаны по-английски для скринридеров). Экраны исходов сменяют ожидание без
 * действия пользователя, поэтому объявляются живой областью `alert`.
 *
 * «К счетам» заменяет адрес с токеном в истории. На время повтора экран отказа остаётся
 * с недоступной «Повторить». Токен нигде не показывается.
 */
export function JoinPage() {
  // Адрес маршрута всегда содержит токен; пустая строка запасна для типизации параметра.
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { state, retry } = useInviteJoin(token);

  // Блок-тело: `navigate` возвращать обещание не должно — обработчик кнопки возвращает `void`.
  const toAccounts = (): void => {
    navigate('/accounts', { replace: true });
  };

  const actions = (withRetry: boolean): ReactNode => (
    <div className="join-actions">
      {withRetry && (
        <Button
          type="primary"
          block
          disabled={state.status === 'failed' && state.retrying}
          onClick={retry}
        >
          {RETRY_LABEL}
        </Button>
      )}
      <Button block onClick={toAccounts}>
        {TO_ACCOUNTS_ACTION}
      </Button>
    </div>
  );

  let outcome: ReactNode;
  switch (state.status) {
    case 'joining':
      outcome = (
        <div className="join-status" role="status">
          <Spin description={JOINING_MESSAGE}>
            <div className="app-state-placeholder" />
          </Spin>
        </div>
      );
      break;
    case 'invalid':
      outcome = (
        <Result
          role="alert"
          icon={null}
          title={INVALID_LINK_TITLE}
          subTitle={INVALID_LINK_MESSAGE}
          extra={actions(false)}
        />
      );
      break;
    case 'own':
      outcome = (
        <Result
          role="alert"
          icon={null}
          title={OWN_ACCOUNT_TITLE}
          subTitle={OWN_ACCOUNT_MESSAGE}
          extra={actions(false)}
        />
      );
      break;
    case 'failed':
      outcome = (
        <Result
          role="alert"
          icon={null}
          title={JOIN_FAILED_TITLE}
          subTitle={state.message}
          extra={actions(true)}
        />
      );
      break;
    default:
      // Присоединение выполнено — переход на раздел «Счета» уже сделан.
      outcome = null;
  }

  return (
    <section aria-labelledby="join-title" className="join">
      <PageTitle id="join-title">{JOIN_TITLE}</PageTitle>
      {outcome}
    </section>
  );
}
