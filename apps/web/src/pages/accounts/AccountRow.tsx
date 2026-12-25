import { DeleteOutlined, EditOutlined, TeamOutlined } from '@ant-design/icons';
import { Button, Tag } from 'antd';
import { Link } from 'react-router';

import type { AccountResponse } from '../../shared/api/generated/model';
import {
  deleteActionLabel,
  membersActionLabel,
  openAccountLabel,
  renameActionLabel,
  roleLabel,
} from './messages';

interface AccountRowProps {
  account: AccountResponse;
  /** Действие «Переименовать счёт «…»»: второй аргумент — сама кнопка (открывший элемент окна). */
  onRename: (account: AccountResponse, trigger: HTMLElement) => void;
  /** Действие «Удалить счёт «…»»: второй аргумент — сама кнопка (открывший элемент окна). */
  onDelete: (account: AccountResponse, trigger: HTMLElement) => void;
  /** Действие «Участники счёта «…»» (обе роли): второй аргумент — сама кнопка. */
  onMembers: (account: AccountResponse, trigger: HTMLElement) => void;
}

/**
 * Строка счёта: имя (переносится), метка роли и действие «Участники счёта «…»» — у счёта обеих
 * ролей, у владельца первым в блоке действий; переименование и удаление — только счёту
 * с ролью `owner`. Доступное имя действия включает имя счёта: имена не уникальны, а значок
 * скрыт от вспомогательных технологий. Для значения роли вне контракта нет ни метки, ни
 * действий — раздел остаётся без управления таким счётом.
 *
 * Имя — ссылка на экран счёта `/accounts/<id>` для обеих ролей: с доступным именем
 * «Открыть счёт «…»» (видимый текст — только имя). Класс `accounts-row__name` остаётся
 * на ссылке — стили и помощники тестов находят имя по нему.
 */
export function AccountRow({ account, onRename, onDelete, onMembers }: AccountRowProps) {
  const label = roleLabel(account.role);
  const hasMembersAction = account.role === 'owner' || account.role === 'member';

  return (
    <li className="accounts-row">
      <div className="accounts-row__text">
        <Link
          to={'/accounts/' + account.id}
          className="accounts-row__name"
          aria-label={openAccountLabel(account.name)}
        >
          {account.name}
        </Link>
        {label !== null && <Tag className="accounts-row__role">{label}</Tag>}
      </div>
      {hasMembersAction && (
        <div className="accounts-row__actions">
          <Button
            type="text"
            className="accounts-row__action"
            aria-label={membersActionLabel(account.name)}
            icon={<TeamOutlined aria-hidden />}
            onClick={(event) => onMembers(account, event.currentTarget)}
          />
          {account.role === 'owner' && (
            <>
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
            </>
          )}
        </div>
      )}
    </li>
  );
}
