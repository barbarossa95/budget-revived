import * as sharingMessages from './messages';

import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { ApiError } from '../../shared/api/mutator';

const { getSharingFailure } = sharingMessages;

it('отказы окна: сеть — общий текст с «Повторить»; 409, 404 и 403 — свои тексты без повтора; 401 — null; тексты модуля — без латиницы', () => {
  expect(getSharingFailure(new ApiError('network', null), 'create-invite')).toEqual({
    text: SERVER_UNREACHABLE_MESSAGE,
    retry: true,
    final: false,
    ownerBlocked: false,
  });
  expect(getSharingFailure(new ApiError('http', 409), 'create-invite')).toEqual({
    text: 'Слишком много активных приглашений. Отзовите одно из существующих.',
    retry: false,
    final: false,
    ownerBlocked: false,
  });
  expect(getSharingFailure(new ApiError('http', 404), 'remove-member')).toEqual({
    text: 'Этот участник уже удалён из счёта.',
    retry: false,
    final: true,
    ownerBlocked: false,
  });
  expect(getSharingFailure(new ApiError('http', 403), 'remove-member')).toEqual({
    text: 'Управлять участниками счёта может только его владелец.',
    retry: false,
    final: true,
    ownerBlocked: true,
  });
  expect(getSharingFailure(new ApiError('http', 401), 'create-invite')).toBeNull();

  const texts = [
    ...(Object.values(sharingMessages) as unknown[]).filter(
      (value): value is string => typeof value === 'string',
    ),
    sharingMessages.membersDialogTitle('Наличные'),
    sharingMessages.removeMemberActionLabel('Пётр'),
    sharingMessages.removeMemberConfirmation('Пётр'),
    sharingMessages.inviteValidUntil('вчера'),
    sharingMessages.inviteCreatedAt('вчера'),
    sharingMessages.inviteExpiresAt('вчера'),
    sharingMessages.revokeInviteActionLabel('вчера'),
  ];
  for (const text of texts) expect(text).not.toMatch(/[A-Za-z]/);
});
