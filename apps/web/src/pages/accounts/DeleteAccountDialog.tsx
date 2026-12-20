import { CloseCircleFilled } from '@ant-design/icons';
import { Alert, Button, Modal } from 'antd';
import { useRef, useState } from 'react';

import type { AccountResponse } from '../../shared/api/generated/model';
import {
  CANCEL_BUTTON,
  DELETE_BUTTON,
  DELETE_DIALOG_TITLE,
  RETRY_LABEL,
  type DialogFailure,
  deleteConfirmation,
  getAccountFailure,
} from './messages';
import { useDeleteAccount } from './useAccounts';

/*
 * Значок antd подписан по-английски для скринридеров — скрыт; состояние названо текстом.
 * Классы уведомления — как на главной странице: перенос строк и действие во всю ширину
 * на узком экране.
 */
const ERROR_ALERT_ICON = <CloseCircleFilled aria-hidden />;
const ALERT_CLASS_NAMES = { root: 'app-alert', actions: 'app-alert__actions' } as const;

interface DeleteAccountDialogProps {
  open: boolean;
  /** Удаляемый счёт; пока окно закрывается анимацией, остаётся прежним (`null` — до первого открытия). */
  account: AccountResponse | null;
  /** Окно закрыто без удаления: «Отмена», Escape, касание затемнения. */
  onCancel: () => void;
  /** Счёт удалён: окно закрывается, фокус — на «Создать счёт» (возвращает раздел). */
  onDeleted: () => void;
}

/**
 * Окно подтверждения удаления счёта: текст с именем счёта и кнопки «Удалить» (опасное
 * действие) и «Отмена». Управляемое окно: смонтировано в разделе постоянно, открыто по
 * свойству `open`; запрос на удаление отправляется только кнопкой «Удалить».
 *
 * Пока запрос идёт, обе кнопки недоступны, окно нельзя закрыть маской и Escape — повторного
 * запроса нет, а результат удаления не должен потеряться из виду. Крестика нет
 * (`closable={false}`): закрывают «Отмена», Escape и маска. Возврат фокуса — задача раздела
 * (эффектом после коммита закрытия), поэтому штатный возврат antd выключен; ловушка фокуса
 * внутри окна остаётся.
 */
export function DeleteAccountDialog({
  open,
  account,
  onCancel,
  onDeleted,
}: DeleteAccountDialogProps) {
  // Сообщение об отказе — состояние окна: сбрасывается в начале каждой отправки (пока запрос
  // в полёте, уведомления и «Повторить» на экране нет) и при закрытии.
  const [failure, setFailure] = useState<DialogFailure | null>(null);

  const remove = useDeleteAccount({
    onMutate: () => setFailure(null),
    onSuccess: () => {
      setFailure(null);
      onDeleted();
    },
    onError: (error: unknown) => setFailure(getAccountFailure(error)),
  });
  const pending = remove.isPending;
  // Счёт больше недоступен (404): удалять нечего — отправка заблокирована до закрытия окна.
  const blocked = pending || failure?.final === true;

  // Предохранитель от повторной отправки: работает сразу после первого вызова, не дожидаясь
  // повторного рендера с заблокированными кнопками (двойной клик). Через него идут и «Удалить»,
  // и «Повторить».
  const submitting = useRef(false);

  const cancel = (): void => {
    if (pending) return;
    setFailure(null);
    onCancel();
  };

  const confirm = (): void => {
    if (submitting.current || blocked || account === null) return;
    submitting.current = true;
    remove.mutate(
      { accountId: account.id },
      {
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };

  return (
    <Modal
      open={open}
      title={DELETE_DIALOG_TITLE}
      centered
      closable={false}
      destroyOnHidden
      mask={{ closable: !pending }}
      keyboard={!pending}
      focusable={{ focusTriggerAfterClose: false }}
      footer={null}
      onCancel={cancel}
    >
      {failure !== null && (
        <Alert
          type="error"
          showIcon
          icon={ERROR_ALERT_ICON}
          title={failure.text}
          // «Повторить» — только для сбоя, который устраняется повтором того же запроса.
          action={
            failure.retry ? (
              <Button className="accounts-dialog__button" disabled={blocked} onClick={confirm}>
                {RETRY_LABEL}
              </Button>
            ) : undefined
          }
          classNames={ALERT_CLASS_NAMES}
        />
      )}
      <p>{account !== null ? deleteConfirmation(account.name) : ''}</p>
      <div className="accounts-dialog__actions">
        <Button className="accounts-dialog__button" disabled={pending} onClick={cancel}>
          {CANCEL_BUTTON}
        </Button>
        <Button
          className="accounts-dialog__button"
          type="primary"
          danger
          disabled={blocked}
          onClick={confirm}
        >
          {DELETE_BUTTON}
        </Button>
      </div>
    </Modal>
  );
}
