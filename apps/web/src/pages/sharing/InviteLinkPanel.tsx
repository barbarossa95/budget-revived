import { CopyOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useState } from 'react';

import { TELEGRAM_BOT_USERNAME } from '../../app/env';
import { copyText } from '../../shared/clipboard/copyText';
import type { InviteCreatedResponse } from '../../shared/api/generated/model';
import { formatInviteMoment } from './inviteDates';
import { inviteLinkFor } from './inviteLinks';
import {
  COPY_FAILED_MESSAGE,
  COPY_LINK_ACTION,
  DONE_BUTTON,
  INVITE_LINK_TITLE,
  INVITE_LINK_WARNING,
  LINK_COPIED_MESSAGE,
  inviteValidUntil,
} from './messages';

interface InviteLinkPanelProps {
  /** Ответ создания приглашения — единственное место, где есть токен; живёт в состоянии окна. */
  invite: InviteCreatedResponse;
  /** Уход с вида ссылки («Готово»): токен и запись мутации стираются. */
  onDone: () => void;
}

/**
 * Вид «Ссылка приглашения»: предупреждение об однократном показе, ссылка (одна — Telegram,
 * когда задано имя бота, иначе веб-адрес источника) блоком, выделяемым целиком одним
 * касанием, срок действия из `expires_at` ответа, «Скопировать» и «Готово».
 *
 * Копирование — Clipboard API с запасным способом; подтверждение — текст в живой области
 * (видит и скринридер), при неудаче — подсказка скопировать вручную, ссылка остаётся.
 */
export function InviteLinkPanel({ invite, onDone }: InviteLinkPanelProps) {
  const link = inviteLinkFor(invite.token, {
    botUsername: TELEGRAM_BOT_USERNAME,
    origin: window.location.origin,
  });
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copy = async (): Promise<void> => {
    setCopyStatus((await copyText(link)) ? 'copied' : 'failed');
  };

  return (
    <div className="sharing-link-panel">
      <p className="sharing-heading">{INVITE_LINK_TITLE}</p>
      <p className="sharing-warning">{INVITE_LINK_WARNING}</p>
      <div className="sharing-link">{link}</div>
      <p>{inviteValidUntil(formatInviteMoment(invite.expires_at))}</p>
      {copyStatus !== 'idle' && (
        <p className="sharing-copy-status" role="status">
          {copyStatus === 'copied' ? LINK_COPIED_MESSAGE : COPY_FAILED_MESSAGE}
        </p>
      )}
      <div className="accounts-dialog__actions">
        <Button
          className="accounts-dialog__button"
          icon={<CopyOutlined aria-hidden />}
          onClick={() => void copy()}
        >
          {COPY_LINK_ACTION}
        </Button>
        <Button className="accounts-dialog__button" type="primary" onClick={onDone}>
          {DONE_BUTTON}
        </Button>
      </div>
    </div>
  );
}
