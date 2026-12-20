import { Alert, Button } from 'antd';

import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON } from '../../app/feedback';
import { UNEXPECTED_RESPONSE_MESSAGE } from '../../shared/api/errors';
import { RETRY_LABEL } from '../accounts/messages';
import { type SharingAction, type SharingFailure, getSharingFailure } from './messages';

interface ListFailureNoticeProps {
  /** Ошибка запроса списка; `null` — ответ 200 не по контракту (тело не читаемо). */
  error: unknown;
  action: SharingAction;
  /** Повторный запрос в полёте: «Повторить» недоступна. */
  fetching: boolean;
  onRetry: () => void;
}

/**
 * Отказ загрузки списка окна (участники или приглашения): общее сообщение и «Повторить» —
 * по тем же правилам, что отказы изменений (`getSharingFailure`); ответ 200 не по контракту —
 * сообщение о нечитаемом ответе с «Повторить». Ответ 401 ветки не имеет: токен удаляет точка
 * отправки, экран заменяет защита маршрутов.
 */
export function ListFailureNotice({ error, action, fetching, onRetry }: ListFailureNoticeProps) {
  const failure: SharingFailure | null =
    error === null
      ? { text: UNEXPECTED_RESPONSE_MESSAGE, retry: true, final: false, ownerBlocked: false }
      : getSharingFailure(error, action);
  if (failure === null) return null;

  return (
    <Alert
      type="error"
      showIcon
      icon={ERROR_ALERT_ICON}
      title={failure.text}
      action={
        failure.retry ? (
          <Button className="accounts-dialog__button" disabled={fetching} onClick={onRetry}>
            {RETRY_LABEL}
          </Button>
        ) : undefined
      }
      classNames={ALERT_CLASS_NAMES}
    />
  );
}
