import { CloseCircleFilled } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal } from 'antd';
import { useRef, useState } from 'react';

import type { AccountResponse } from '../../shared/api/generated/model';
import { ACCOUNT_NAME_RULES, trimAccountName } from './accountName';
import {
  CANCEL_BUTTON,
  CREATE_BUTTON,
  CREATE_DIALOG_TITLE,
  NAME_LABEL,
  SAVE_BUTTON,
  RENAME_DIALOG_TITLE,
  RETRY_LABEL,
  type DialogFailure,
  getAccountFailure,
} from './messages';
import { useCreateAccount, useRenameAccount } from './useAccounts';

/*
 * Значок antd подписан по-английски для скринридеров — скрыт; состояние названо текстом.
 * Классы уведомления — как на главной странице: перенос строк и действие во всю ширину
 * на узком экране.
 */
const ERROR_ALERT_ICON = <CloseCircleFilled aria-hidden />;
const ALERT_CLASS_NAMES = { root: 'app-alert', actions: 'app-alert__actions' } as const;

interface AccountFormValues {
  name: string;
}

interface AccountFormDialogProps {
  open: boolean;
  /** Счёт для переименования; `null` — создание нового счёта. */
  account: AccountResponse | null;
  /** Окно закрыто без изменения: «Отмена», Escape, касание затемнения. */
  onCancel: () => void;
  /** Счёт создан или переименован: окно закрывается (фокус возвращает раздел). */
  onSubmitted: () => void;
}

/**
 * Окно формы счёта: создание (поле «Название» пустое, кнопка «Создать») или переименование
 * (поле заполнено текущим именем, кнопка «Сохранить»). Управляемое окно: смонтировано
 * в разделе постоянно, открыто по свойству `open`; форма создаётся заново при каждом
 * открытии (`destroyOnHidden`) — без прежних значений и ошибок.
 *
 * Пока запрос идёт, окно нельзя закрыть маской и Escape — результат изменения не должен
 * потеряться из виду, «Отмена» на это время блокируется. Крестика нет (`closable={false}`):
 * его значок подписан по-английски для скринридеров, а закрывают «Отмена», Escape и маска.
 * Возврат фокуса после закрытия — задача раздела (эффектом после коммита закрытия), поэтому
 * штатный возврат antd в конце анимации выключен; ловушка фокуса внутри окна остаётся.
 */
export function AccountFormDialog({
  open,
  account,
  onCancel,
  onSubmitted,
}: AccountFormDialogProps) {
  // Сообщение об отказе — состояние окна: сбрасывается в начале каждой отправки (пока запрос
  // в полёте, уведомления и «Повторить» на экране нет) и при закрытии — новое открытие
  // начинается без него.
  const [failure, setFailure] = useState<DialogFailure | null>(null);

  const mutationHooks = {
    onMutate: () => setFailure(null),
    onSuccess: () => {
      setFailure(null);
      onSubmitted();
    },
    onError: (error: unknown) => setFailure(getAccountFailure(error)),
  };
  const create = useCreateAccount(mutationHooks);
  const rename = useRenameAccount(mutationHooks);
  const creating = account === null;
  const mutation = creating ? create : rename;
  const pending = mutation.isPending;

  // Предохранитель от повторной отправки: работает сразу после первого вызова, не дожидаясь
  // повторного рендера с заблокированной кнопкой (двойной клик). Через него идут и отправляющая
  // кнопка, и «Повторить» — обе отправляют форму.
  const submitting = useRef(false);

  const submit = ({ name }: AccountFormValues): void => {
    if (submitting.current || submitBlocked) return;
    submitting.current = true;
    const data = { name: trimAccountName(name) };
    const settled = {
      onSettled: (): void => {
        submitting.current = false;
      },
    };
    if (creating) create.mutate({ data }, settled);
    else rename.mutate({ accountId: account.id, data }, settled);
  };

  const cancel = (): void => {
    if (pending) return;
    setFailure(null);
    onCancel();
  };

  // Счёт больше недоступен (404): изменять нечего — отправка заблокирована до закрытия окна.
  const submitBlocked = pending || failure?.final === true;

  return (
    <Modal
      open={open}
      title={creating ? CREATE_DIALOG_TITLE : RENAME_DIALOG_TITLE}
      centered
      closable={false}
      destroyOnHidden
      mask={{ closable: !pending }}
      keyboard={!pending}
      focusable={{ focusTriggerAfterClose: false }}
      footer={null}
      onCancel={cancel}
    >
      <Form<AccountFormValues>
        layout="vertical"
        requiredMark={false}
        initialValues={{ name: creating ? '' : account.name }}
        onFinish={submit}
        aria-busy={pending}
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
                <Button htmlType="submit" className="accounts-dialog__button" disabled={pending}>
                  {RETRY_LABEL}
                </Button>
              ) : undefined
            }
            classNames={ALERT_CLASS_NAMES}
          />
        )}
        <Form.Item name="name" label={NAME_LABEL} rules={ACCOUNT_NAME_RULES}>
          <Input autoComplete="off" />
        </Form.Item>
        <div className="accounts-dialog__actions">
          <Button className="accounts-dialog__button" disabled={pending} onClick={cancel}>
            {CANCEL_BUTTON}
          </Button>
          <Button
            className="accounts-dialog__button"
            type="primary"
            htmlType="submit"
            disabled={submitBlocked}
          >
            {creating ? CREATE_BUTTON : SAVE_BUTTON}
          </Button>
        </div>
      </Form>
    </Modal>
  );
}
