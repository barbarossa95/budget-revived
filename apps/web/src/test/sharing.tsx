import type {
  AccountResponse,
  InviteCreatedResponse,
  InviteResponse,
  MemberResponse,
} from '../shared/api/generated/model';

import { jsonResponse } from './auth';

/*
 * Фикстуры и помощники совместного доступа. Типы — только сгенерированные: рукописных
 * типов данных API в тестах нет.
 */

/** Владелец счёта «Наличные» — тот же пользователь, что создаёт `renderApp({ signedIn: true })`. */
export const OWNER: MemberResponse = {
  user_id: '5b0c1c8e-6b1e-4a3a-9f6a-2a6a0c9f7c1a',
  name: 'Иван Петров',
  role: 'owner',
  joined_at: '2026-12-01T10:00:00Z',
};

/** Участники «Пётр» и «Анна» — присоединились позже владельца, в этом порядке. */
export const PYOTR: MemberResponse = {
  user_id: '2f1d0c3b-7a4e-4b5c-8d6e-9f0a1b2c3d4e',
  name: 'Пётр',
  role: 'member',
  joined_at: '2026-12-10T10:00:00Z',
};

export const ANNA: MemberResponse = {
  user_id: '9a8b7c6d-5e4f-4321-8a09-b8c7d6e5f4a3',
  name: 'Анна',
  role: 'member',
  joined_at: '2026-12-11T10:00:00Z',
};

/** Владелец и два участника в порядке ответа сервера. */
export const MEMBERS: MemberResponse[] = [OWNER, PYOTR, ANNA];

/** Активное приглашение — без токена, как в списке. */
export const INVITE: InviteResponse = {
  id: '3c4d5e6f-7a8b-4c9d-0e1f-2a3b4c5d6e7f',
  created_at: '2026-12-20T10:00:00Z',
  expires_at: '2026-12-27T10:00:00Z',
};

/** Токен приглашения — короткий, чтобы проверять, что он не попадает на экран. */
export const INVITE_TOKEN = 't';

/** Ответ создания приглашения — единственный, где есть токен. */
export const INVITE_CREATED: InviteCreatedResponse = { ...INVITE, token: INVITE_TOKEN };

/** Ответ 200 присоединения: счёт с ролью `member`. */
export const joinedResponse = (account: AccountResponse) =>
  jsonResponse({ ...account, role: 'member' }, 200);

export const membersResponse = (list: MemberResponse[]) => jsonResponse(list, 200);

export const invitesResponse = (list: InviteResponse[]) => jsonResponse(list, 200);

export const inviteCreatedResponse = (invite: InviteCreatedResponse = INVITE_CREATED) =>
  jsonResponse(invite, 201);
