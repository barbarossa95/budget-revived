import { Alert, Button, Modal } from 'antd';
import { useRef, useState, type ReactNode } from 'react';

import { ALERT_CLASS_NAMES, ERROR_ALERT_ICON, PENDING_LOADING } from '../../app/feedback';
import type {
  AccountResponse,
  InviteCreatedResponse,
  MemberResponse,
} from '../../shared/api/generated/model';
import { CANCEL_BUTTON, CLOSE_BUTTON, DELETE_BUTTON, RETRY_LABEL } from '../accounts/messages';
import { InvitesList } from './InvitesList';
import { InviteLinkPanel } from './InviteLinkPanel';
import { MembersList } from './MembersList';
import {
  CREATE_INVITE_ACTION,
  REMOVE_MEMBER_REVOKES_INVITES_MESSAGE,
  REMOVE_MEMBER_TITLE,
  type SharingAction,
  type SharingFailure,
  getSharingFailure,
  membersDialogTitle,
  removeMemberConfirmation,
} from './messages';
import {
  useAccountInvites,
  useAccountMembers,
  useCreateInvite,
  useRemoveMember,
  useRevokeInvite,
} from './useSharing';

/** Что показано в окне: списки, подтверждение удаления или вид ссылки. */
type SharingView = 'members' | 'remove' | 'invite';

/** Повторяемое действие после отказа: то же изменение с теми же параметрами. */
type RetryTarget =
  | { kind: 'create-invite' }
  | { kind: 'revoke-invite'; inviteId: string }
  | { kind: 'remove-member' };

interface SharingDialogProps {
  open: boolean;
  /** Счёт окна; пока окно закрывается анимацией, остаётся прежним (`null` — до первого открытия). */
  account: AccountResponse | null;
  /**
   * Окно закрыто: «Закрыть», «Готово»-путь, Escape, касание затемнения (в подтверждении
   * удаления Escape и затемнение возвращают к списку, не закрывая окно).
   */
  onClose: () => void;
}

/**
 * Окно «Участники счёта «…»» — один `Modal` с тремя видами: `members` (списки и кнопки),
 * `remove` (подтверждение удаления участника), `invite` (вид «Ссылка приглашения»). Смена
 * содержимого вместо стека окон: одна ловушка фокуса и один возврат фокуса. Свойства окна —
 * как у остальных окон раздела; возврат фокуса после закрытия — задача раздела.
 *
 * Владельцу показываются участники, раздел «Приглашения», «Пригласить по ссылке» и действия
 * удаления и отзыва; участнику — только список участников (запрос приглашений не отправляется).
 *
 * Токен приглашения живёт только в состоянии вида ссылки и в записи мутации создания: уход
 * с вида («Готово», закрытие окна) стирает состояние и сбрасывает мутацию (`reset()` при
 * `gcTime: 0` удаляет запись с ответом 201 из кэша).
 *
 * Пока запрос изменения идёт, кнопки окна недоступны, окно нельзя закрыть маской и Escape —
 * повторного запроса нет, а результат не должен потеряться из виду.
 *
 * Escape и касание затемнения закрывают окно, а в подтверждении удаления — как «Отмена» —
 * возвращают к списку участников, не закрывая окно.
 */
export function SharingDialog({ open, account, onClose }: SharingDialogProps) {
  const accountId = account?.id ?? '';
  const isOwner = account?.role === 'owner';
  const [view, setView] = useState<SharingView>('members');
  const [memberToRemove, setMemberToRemove] = useState<MemberResponse | null>(null);
  const [createdInvite, setCreatedInvite] = useState<InviteCreatedResponse | null>(null);
  const [failure, setFailure] = useState<{ failure: SharingFailure; target: RetryTarget } | null>(
    null,
  );
  // Предохранитель от повторной отправки (двойной клик, два вызова в одном тике).
  const submitting = useRef(false);

  // Сообщение об отказе вместе с действием, которое его повторит.
  const onFailure =
    (action: SharingAction, target: RetryTarget) =>
    (error: unknown): void => {
      const sharingFailure = getSharingFailure(error, action);
      if (sharingFailure !== null) setFailure({ failure: sharingFailure, target });
    };

  const create = useCreateInvite(accountId, {
    onMutate: () => setFailure(null),
    onSuccess: ({ data }) => {
      setFailure(null);
      setCreatedInvite(data);
      setView('invite');
    },
    onError: onFailure('create-invite', { kind: 'create-invite' }),
  });
  const revoke = useRevokeInvite(accountId, {
    onMutate: () => setFailure(null),
    onSuccess: () => setFailure(null),
    onError: (error, { inviteId }) =>
      onFailure('revoke-invite', { kind: 'revoke-invite', inviteId })(error),
  });
  const remove = useRemoveMember(accountId, {
    onMutate: () => setFailure(null),
    onSuccess: () => {
      setFailure(null);
      setMemberToRemove(null);
      setView('members');
    },
    onError: onFailure('remove-member', { kind: 'remove-member' }),
  });

  const pending = create.isPending || revoke.isPending || remove.isPending;
  const members = useAccountMembers({ accountId, enabled: open && account !== null });
  const invites = useAccountInvites({ accountId, enabled: open && isOwner });

  // Действия владельца недоступны, пока запрос изменения идёт, после окончательного отказа
  // изменения (403 — право управления потеряно) и пока загрузка списка не закончилась 403:
  // право потеряно и до первого нажатия. Успешный повтор загрузки снимает блокировку.
  const loadBlocked = (error: unknown): boolean =>
    getSharingFailure(error, 'load-members')?.ownerBlocked === true;
  const ownerBlocked =
    pending ||
    loadBlocked(members.error) ||
    loadBlocked(invites.error) ||
    failure?.failure.ownerBlocked === true;

  const forgetInvite = (): void => {
    setCreatedInvite(null);
    create.reset();
  };

  const close = (): void => {
    if (pending) return;
    forgetInvite();
    setFailure(null);
    setMemberToRemove(null);
    setView('members');
    onClose();
  };

  const submit = (target: RetryTarget): void => {
    if (submitting.current || ownerBlocked) return;
    const settled = {
      onSettled: (): void => {
        submitting.current = false;
      },
    };
    switch (target.kind) {
      case 'create-invite':
        submitting.current = true;
        create.mutate({ accountId }, settled);
        return;
      case 'revoke-invite':
        submitting.current = true;
        revoke.mutate({ accountId, inviteId: target.inviteId }, settled);
        return;
      case 'remove-member': {
        if (memberToRemove === null) return;
        submitting.current = true;
        remove.mutate({ accountId, userId: memberToRemove.user_id }, settled);
      }
    }
  };

  const askToRemove = (member: MemberResponse): void => {
    setFailure(null);
    setMemberToRemove(member);
    setView('remove');
  };

  const cancelRemove = (): void => {
    if (pending) return;
    setFailure(null);
    setMemberToRemove(null);
    setView('members');
  };

  const retry = (): void => {
    if (failure === null) return;
    submit(failure.target);
  };

  const failureNotice =
    failure === null ? null : (
      <Alert
        type="error"
        showIcon
        icon={ERROR_ALERT_ICON}
        title={failure.failure.text}
        action={
          failure.failure.retry ? (
            <Button className="accounts-dialog__button" disabled={pending} onClick={retry}>
              {RETRY_LABEL}
            </Button>
          ) : undefined
        }
        classNames={ALERT_CLASS_NAMES}
      />
    );

  const hasInvites = (invites.data?.data ?? []).length > 0;
  const removeBlocked =
    pending || (failure?.failure.final === true && failure.target.kind === 'remove-member');

  let content: ReactNode;
  if (view === 'invite' && createdInvite !== null) {
    content = (
      <InviteLinkPanel
        invite={createdInvite}
        onDone={() => {
          forgetInvite();
          setView('members');
        }}
      />
    );
  } else if (view === 'remove' && memberToRemove !== null) {
    content = (
      <>
        {failureNotice}
        <p className="sharing-heading">{REMOVE_MEMBER_TITLE}</p>
        <p>{removeMemberConfirmation(memberToRemove.name)}</p>
        {hasInvites && <p>{REMOVE_MEMBER_REVOKES_INVITES_MESSAGE}</p>}
        <div className="accounts-dialog__actions">
          <Button className="accounts-dialog__button" disabled={pending} onClick={cancelRemove}>
            {CANCEL_BUTTON}
          </Button>
          <Button
            className="accounts-dialog__button"
            type="primary"
            danger
            disabled={removeBlocked}
            loading={remove.isPending ? PENDING_LOADING : false}
            onClick={() => submit({ kind: 'remove-member' })}
          >
            {DELETE_BUTTON}
          </Button>
        </div>
      </>
    );
  } else {
    content = (
      <>
        {failureNotice}
        <MembersList
          query={members}
          isOwner={isOwner}
          actionsDisabled={ownerBlocked}
          onRemove={askToRemove}
        />
        {isOwner && (
          <InvitesList
            query={invites}
            actionsDisabled={ownerBlocked}
            onRevoke={(invite) => submit({ kind: 'revoke-invite', inviteId: invite.id })}
          />
        )}
        <div className="accounts-dialog__actions sharing-actions">
          {isOwner && (
            <Button
              className="accounts-dialog__button"
              type="primary"
              disabled={ownerBlocked}
              loading={create.isPending ? PENDING_LOADING : false}
              onClick={() => submit({ kind: 'create-invite' })}
            >
              {CREATE_INVITE_ACTION}
            </Button>
          )}
          <Button className="accounts-dialog__button" onClick={close}>
            {CLOSE_BUTTON}
          </Button>
        </div>
      </>
    );
  }

  return (
    <Modal
      open={open}
      title={account !== null ? membersDialogTitle(account.name) : ''}
      centered
      closable={false}
      destroyOnHidden
      mask={{ closable: !pending }}
      keyboard={!pending}
      focusable={{ focusTriggerAfterClose: false }}
      footer={null}
      onCancel={view === 'remove' ? cancelRemove : close}
    >
      {content}
    </Modal>
  );
}
