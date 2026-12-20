import { CheckCircleFilled, PlusOutlined } from '@ant-design/icons';
import { Alert, Button } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { PageTitle } from '../app/PageTitle';
import { ALERT_CLASS_NAMES } from '../app/feedback';
import type { AccountResponse } from '../shared/api/generated/model';
import { AccountFormDialog } from './accounts/AccountFormDialog';
import { AccountsList } from './accounts/AccountsList';
import { DeleteAccountDialog } from './accounts/DeleteAccountDialog';
import { ACCOUNTS_TITLE, CLOSE_BUTTON, CREATE_ACTION } from './accounts/messages';
import { useAccounts } from './accounts/useAccounts';
import { joinedAccountName } from './join/joinState';
import { joinedNotice } from './join/messages';
import { SharingDialog } from './sharing/SharingDialog';

/** Что открыто: окно и элемент, открывший его (`null` — все окна закрыты). */
type DialogState =
  | { kind: 'create'; trigger: HTMLElement }
  | { kind: 'rename'; account: AccountResponse; trigger: HTMLElement }
  | { kind: 'delete'; account: AccountResponse; trigger: HTMLElement }
  | { kind: 'sharing'; account: AccountResponse; trigger: HTMLElement };

/** Куда вернуть фокус после закрытия окна. */
interface FocusTarget {
  trigger: HTMLElement | null;
  /** На кнопку «Создать счёт», а не на открывший элемент. */
  toCreate: boolean;
}

/**
 * Раздел «Счета»: заголовок, уведомление о присоединении, список счетов пользователя
 * (`GET /api/accounts`), кнопка «Создать счёт», окно формы (создание и переименование),
 * окно подтверждения удаления и окно «Участники счёта». Список — состояние запроса в кэше;
 * раздел не хранит его копий.
 *
 * Кнопка создания — один и тот же элемент во всех состояниях (в пустом состоянии — прямо
 * под приглашением), скрыта только во время первой загрузки: так элемент, открывший окно,
 * всегда существует, и фокус после закрытия окна возвращается на него.
 */
export function AccountsPage() {
  const accounts = useAccounts();
  const location = useLocation();
  const navigate = useNavigate();
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const focusTarget = useRef<FocusTarget | null>(null);

  // Уведомление «Вы присоединились к счёту «…»»: имя приходит состоянием маршрута от экрана
  // присоединения и запоминается здесь один раз, а запись истории сразу заменяется записью
  // без состояния — перезагрузка и возврат в раздел не показывают уведомление повторно.
  //
  // Раздел может быть открыт заранее: пользователь ушёл на «Счета» нижней навигацией во время
  // запроса присоединения, и ответ сменил состояние маршрута уже в открытом разделе. Поэтому
  // имя запоминается при каждом изменении состояния маршрута, а не только при монтировании
  // (правило «хранить сведения о прошлых рендерах», без setState в эффекте).
  const [notice, setNotice] = useState<string | null>(() => joinedAccountName(location.state));
  const [seenRouteState, setSeenRouteState] = useState<unknown>(location.state);
  if (location.state !== seenRouteState) {
    setSeenRouteState(location.state);
    const name = joinedAccountName(location.state);
    if (name !== null) setNotice(name);
  }
  useEffect(() => {
    // Иное состояние маршрута (не о присоединении) запись истории не заменяет.
    if (joinedAccountName(location.state) === null) return;
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: null },
    );
  }, [location.state, location.pathname, location.search, location.hash, navigate]);

  // Счёт, для которого открыты окна, переживает закрытие: пока окно закрывается анимацией,
  // его содержимое (заголовок, имя счёта) остаётся прежним, а не сменяется на другой режим.
  const [formAccount, setFormAccount] = useState<AccountResponse | null>(null);
  const [deleteAccount, setDeleteAccount] = useState<AccountResponse | null>(null);
  const [sharingAccount, setSharingAccount] = useState<AccountResponse | null>(null);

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
      {notice !== null && (
        // Значок antd подписан по-английски для скринридеров — скрыт; штатный крестик
        // уведомления не используется по той же причине: закрывает текстовая кнопка.
        // Живая область объявляет уведомление без действия пользователя.
        <Alert
          type="success"
          role="status"
          showIcon
          className="accounts-notice"
          icon={<CheckCircleFilled aria-hidden />}
          title={joinedNotice(notice)}
          action={
            <Button className="accounts-dialog__button" onClick={() => setNotice(null)}>
              {CLOSE_BUTTON}
            </Button>
          }
          classNames={ALERT_CLASS_NAMES}
        />
      )}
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
        onMembers={(account, trigger) => {
          setSharingAccount(account);
          setDialog({ kind: 'sharing', account, trigger });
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
      <SharingDialog
        open={dialog?.kind === 'sharing'}
        account={sharingAccount}
        onClose={() => closeDialog()}
      />
    </section>
  );
}
