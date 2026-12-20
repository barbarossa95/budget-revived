import { DeleteOutlined, EditOutlined } from '@ant-design/icons';
import { Button, Tag } from 'antd';

import type { AccountResponse } from '../../shared/api/generated/model';
import { deleteActionLabel, renameActionLabel, roleLabel } from './messages';

interface AccountRowProps {
  account: AccountResponse;
  /** Действие «Переименовать счёт «…»»: второй аргумент — сама кнопка (открывший элемент окна). */
  onRename: (account: AccountResponse, trigger: HTMLElement) => void;
  /** Действие «Удалить счёт «…»»: второй аргумент — сама кнопка (открывший элемент окна). */
  onDelete: (account: AccountResponse, trigger: HTMLElement) => void;
}

/**
 * Строка счёта: имя (переносится), метка роли и — только счёту с ролью `owner` — действия
 * переименования и удаления. Доступное имя действия включает имя счёта: имена не уникальны,
 * а значок скрыт от вспомогательных технологий. Для значения роли вне контракта нет ни
 * метки, ни действий — раздел остаётся без управления таким счётом.
 */
export function AccountRow({ account, onRename, onDelete }: AccountRowProps) {
  const label = roleLabel(account.role);

  return (
    <li className="accounts-row">
      <div className="accounts-row__text">
        <span className="accounts-row__name">{account.name}</span>
        {label !== null && <Tag className="accounts-row__role">{label}</Tag>}
      </div>
      {account.role === 'owner' && (
        <div className="accounts-row__actions">
          <Button
            type="text"
            className="accounts-row__action"
            aria-label={renameActionLabel(account.name)}
            icon={<EditOutlined aria-hidden />}
            onClick={(event) => onRename(account, event.currentTarget)}
          />
          <Button
            type="text"
            danger
            className="accounts-row__action"
            aria-label={deleteActionLabel(account.name)}
            icon={<DeleteOutlined aria-hidden />}
            onClick={(event) => onDelete(account, event.currentTarget)}
          />
        </div>
      )}
    </li>
  );
}
