import { PlusOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useEffect, useRef, useState } from 'react';

import { PageTitle } from '../app/PageTitle';
import type { AccountResponse } from '../shared/api/generated/model';
import { AccountFormDialog } from './accounts/AccountFormDialog';
import { AccountsList } from './accounts/AccountsList';
import { DeleteAccountDialog } from './accounts/DeleteAccountDialog';
import { ACCOUNTS_TITLE, CREATE_ACTION } from './accounts/messages';
import { useAccounts } from './accounts/useAccounts';

/** Что открыто: окно и элемент, открывший его (`null` — все окна закрыты). */
type DialogState =
  | { kind: 'create'; trigger: HTMLElement }
  | { kind: 'rename'; account: AccountResponse; trigger: HTMLElement }
  | { kind: 'delete'; account: AccountResponse; trigger: HTMLElement };

/** Куда вернуть фокус после закрытия окна. */
interface FocusTarget {
  trigger: HTMLElement | null;
  /** На кнопку «Создать счёт», а не на открывший элемент. */
  toCreate: boolean;
}

/**
 * Раздел «Счета»: заголовок, список счетов пользователя (`GET /api/accounts`), кнопка
 * «Создать счёт», окно формы (создание и переименование) и окно подтверждения удаления.
 * Список — состояние запроса в кэше; раздел не хранит его копий.
 *
 * Кнопка создания — один и тот же элемент во всех состояниях (в пустом состоянии — прямо
 * под приглашением), скрыта только во время первой загрузки: так элемент, открывший окно,
 * всегда существует, и фокус после закрытия окна возвращается на него.
 */
export function AccountsPage() {
  const accounts = useAccounts();
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const focusTarget = useRef<FocusTarget | null>(null);

  // Счёт, для которого открыты окна, переживает закрытие: пока окно закрывается анимацией,
  // его содержимое (заголовок, имя счёта) остаётся прежним, а не сменяется на другой режим.
  const [formAccount, setFormAccount] = useState<AccountResponse | null>(null);
  const [deleteAccount, setDeleteAccount] = useState<AccountResponse | null>(null);

  // Закрытие окна: запоминается цель возврата фокуса, а сам фокус ставит эффект ниже —
  // после коммита закрытия. Синхронный `.focus()` в обработчике запрещён: в браузере окно
  // держит ловушку фокуса, и она вернула бы фокус в закрывающееся окно — там он и потерялся бы.
  const closeDialog = (toCreate = false): void => {
    focusTarget.current = { trigger: dialog?.trigger ?? null, toCreate };
    setDialog(null);
  };

  // После коммита закрытия ловушка фокуса уже не активна: фокус — на открывший элемент,
  // а если его просят заменить или он уже удалён из документа (строка счёта исчезла),
  // на кнопку «Создать счёт». Цель вычисляется в момент возврата, а не нажатия. Замену
  // просят после удаления и после окончательного отказа (404): строка счёта исчезнет
  // с ответом обновления списка — быть может, уже после возврата фокуса на её действие.
  useEffect(() => {
    if (dialog !== null) return;
    const target = focusTarget.current;
    if (target === null) return;
    focusTarget.current = null;
    const trigger = target.trigger;
    const element =
      target.toCreate || trigger === null || !trigger.isConnected
        ? createButtonRef.current
        : trigger;
    element?.focus();
  }, [dialog]);

  const createButton = (
    <Button
      ref={createButtonRef}
      type="dashed"
      block
      className="accounts-create"
      icon={<PlusOutlined aria-hidden />}
      onClick={(event) => {
        setFormAccount(null);
        setDialog({ kind: 'create', trigger: event.currentTarget });
      }}
    >
      {CREATE_ACTION}
    </Button>
  );

  return (
    <section aria-labelledby="accounts-title">
      <PageTitle id="accounts-title">{ACCOUNTS_TITLE}</PageTitle>
      <AccountsList
        query={accounts}
        createButton={createButton}
        onRename={(account, trigger) => {
          setFormAccount(account);
          setDialog({ kind: 'rename', account, trigger });
        }}
        onDelete={(account, trigger) => {
          setDeleteAccount(account);
          setDialog({ kind: 'delete', account, trigger });
        }}
      />
      <AccountFormDialog
        open={dialog?.kind === 'create' || dialog?.kind === 'rename'}
        account={formAccount}
        onCancel={() => closeDialog()}
        onSubmitted={() => closeDialog()}
        onUnavailable={() => closeDialog(true)}
      />
      <DeleteAccountDialog
        open={dialog?.kind === 'delete'}
        account={deleteAccount}
        onCancel={() => closeDialog()}
        onDeleted={() => closeDialog(true)}
        onUnavailable={() => closeDialog(true)}
      />
    </section>
  );
}
