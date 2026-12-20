import { DeleteOutlined } from '@ant-design/icons';
import { Button, Spin, Tag } from 'antd';

import type { MemberResponse } from '../../shared/api/generated/model';
import { ListFailureNotice } from './ListFailureNotice';
import {
  MEMBER_LABEL,
  MEMBERS_LOADING_MESSAGE,
  OWNER_LABEL,
  removeMemberActionLabel,
} from './messages';
import type { useAccountMembers } from './useSharing';

interface MembersListProps {
  /** Результат запроса участников: список не хранит копий, все состояния выводятся из него. */
  query: ReturnType<typeof useAccountMembers>;
  /** Окно открыл владелец: у строк участников есть действие удаления. */
  isOwner: boolean;
  /** Действия заблокированы (запрос в полёте или окончательный отказ). */
  actionsDisabled: boolean;
  onRemove: (member: MemberResponse) => void;
}

/** Метка роли в окне — текстовая; для значения вне контракта метки нет. */
const memberRoleLabel = (role: string): string | null => {
  switch (role) {
    case 'owner':
      return OWNER_LABEL;
    case 'member':
      return MEMBER_LABEL;
    default:
      return null;
  }
};

/**
 * Список участников окна «Участники счёта»: по строке на участника в порядке ответа сервера —
 * имя и метка роли («Владелец» / «Участник»); у строки участника (не владельца) для владельца —
 * действие «Удалить участника «<имя>»». Пока ответ не получен — «Загружаем участников…»;
 * при сбое — общее сообщение и «Повторить»; технические строки не отображаются.
 */
export function MembersList({ query, isOwner, actionsDisabled, onRemove }: MembersListProps) {
  if (query.isPending && query.error === null) {
    return (
      <Spin description={MEMBERS_LOADING_MESSAGE}>
        <div className="app-state-placeholder" />
      </Spin>
    );
  }

  const list = query.data?.data;
  if (!Array.isArray(list)) {
    return (
      <ListFailureNotice
        error={query.error}
        action="load-members"
        fetching={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }

  return (
    <ul className="sharing-list">
      {list.map((member) => {
        const label = memberRoleLabel(member.role);
        return (
          <li key={member.user_id} className="sharing-row">
            <div className="sharing-row__text">
              <span className="sharing-row__name">{member.name}</span>
              {label !== null && <Tag className="sharing-row__label">{label}</Tag>}
            </div>
            {isOwner && member.role === 'member' && (
              <Button
                type="text"
                danger
                className="accounts-row__action"
                aria-label={removeMemberActionLabel(member.name)}
                icon={<DeleteOutlined aria-hidden />}
                disabled={actionsDisabled}
                onClick={() => onRemove(member)}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
