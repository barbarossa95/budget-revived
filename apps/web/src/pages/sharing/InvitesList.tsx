import { StopOutlined } from '@ant-design/icons';
import { Button, Spin } from 'antd';

import type { InviteResponse } from '../../shared/api/generated/model';
import { formatInviteMoment } from './inviteDates';
import { ListFailureNotice } from './ListFailureNotice';
import {
  INVITES_HEADING,
  INVITES_LOADING_MESSAGE,
  NO_INVITES_MESSAGE,
  inviteCreatedAt,
  inviteExpiresAt,
  revokeInviteActionLabel,
} from './messages';
import type { useAccountInvites } from './useSharing';

interface InvitesListProps {
  /** Результат запроса приглашений: список не хранит копий. */
  query: ReturnType<typeof useAccountInvites>;
  /** Действия заблокированы (запрос в полёте или окончательный отказ). */
  actionsDisabled: boolean;
  onRevoke: (invite: InviteResponse) => void;
}

/**
 * Раздел «Приглашения» окна (только владельцу): по строке на каждое активное приглашение
 * в порядке ответа сервера — «Создано <дата и время>» и «Действует до <дата и время>»
 * в местном времени на русском; без приглашений — «Активных приглашений нет.»; у строки —
 * действие «Отозвать приглашение, созданное <дата и время>». Ссылок и токенов в списке нет:
 * сервер их не возвращает.
 */
export function InvitesList({ query, actionsDisabled, onRevoke }: InvitesListProps) {
  let content;
  if (query.isPending && query.error === null) {
    content = (
      <Spin description={INVITES_LOADING_MESSAGE}>
        <div className="app-state-placeholder" />
      </Spin>
    );
  } else {
    const list = query.data?.data;
    content = !Array.isArray(list) ? (
      <ListFailureNotice
        error={query.error}
        action="load-invites"
        fetching={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    ) : list.length === 0 ? (
      <p className="sharing-section__empty">{NO_INVITES_MESSAGE}</p>
    ) : (
      <ul className="sharing-list">
        {list.map((invite) => {
          const created = formatInviteMoment(invite.created_at);
          return (
            <li key={invite.id} className="sharing-row">
              <div className="sharing-row__text">
                <span className="sharing-row__name">{inviteCreatedAt(created)}</span>
                <span className="sharing-row__label">
                  {inviteExpiresAt(formatInviteMoment(invite.expires_at))}
                </span>
              </div>
              <Button
                type="text"
                danger
                className="accounts-row__action"
                aria-label={revokeInviteActionLabel(created)}
                icon={<StopOutlined aria-hidden />}
                disabled={actionsDisabled}
                onClick={() => onRevoke(invite)}
              />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="sharing-section">
      {/* Заголовок раздела — обычный текст: единственный h1 на странице — заголовок страницы. */}
      <div className="sharing-section__title">{INVITES_HEADING}</div>
      {content}
    </div>
  );
}
