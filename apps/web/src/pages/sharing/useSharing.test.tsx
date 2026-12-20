import { screen, waitFor } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { emptyResponse, jsonResponse, requestedUrls, stubFetch } from '../../test/auth';
import { accountsResponse } from '../../test/accounts';
import { INVITE, inviteCreatedResponse, membersResponse } from '../../test/sharing';
import { renderApp } from '../../test/render';
import {
  getGetAccountsByAccountIdInvitesQueryKey,
  getGetAccountsByAccountIdMembersQueryKey,
} from '../../shared/api/generated';
import { useAccounts } from '../accounts/useAccounts';
import {
  useAccountInvites,
  useAccountMembers,
  useCreateInvite,
  useRemoveMember,
  useRevokeInvite,
} from './useSharing';

const ACCOUNT = '0b4f1a2e-6c3d-4e5f-8a7b-9c0d1e2f3a4b';
const BASE = `/api/accounts/${ACCOUNT}`;
const MEMBERS = `${BASE}/members`;
const INVITES = `${BASE}/invites`;
const LIST = '/api/accounts';

/** Щуп: включает запросы кнопкой и вызывает каждое изменение своей кнопкой. */
function SharingProbe() {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  // Список счетов активен, как в разделе «Счета»: после 404 он перезапрашивается.
  useAccounts();
  useAccountMembers({ accountId: ACCOUNT, enabled });
  useAccountInvites({ accountId: ACCOUNT, enabled });
  const create = useCreateInvite(ACCOUNT);
  const revoke = useRevokeInvite(ACCOUNT);
  const remove = useRemoveMember(ACCOUNT);
  return (
    <>
      <output aria-label="Ключ участников">
        {JSON.stringify(
          queryClient.getQueryData(getGetAccountsByAccountIdMembersQueryKey(ACCOUNT))?.data,
        )}
      </output>
      <button onClick={() => setEnabled(true)}>Включить</button>
      <button onClick={() => create.mutate({ accountId: ACCOUNT })}>Создать приглашение</button>
      <button onClick={() => revoke.mutate({ accountId: ACCOUNT, inviteId: INVITE.id })}>
        Отозвать
      </button>
      <button onClick={() => remove.mutate({ accountId: ACCOUNT, userId: 'u-2' })}>
        Удалить участника
      </button>
    </>
  );
}

const calls = (fetchMock: ReturnType<typeof stubFetch>, from: number): string[] =>
  fetchMock.mock.calls.slice(from).map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`);

it('Запросы — только при enabled, ключи с идентификатором счёта; изменения обновляют списки по правилам, 404 — ещё и список счетов', async () => {
  const fetchMock = stubFetch(
    // Список счетов щупа.
    accountsResponse([]),
    // Включение запросов.
    membersResponse([]),
    jsonResponse([], 200),
    // Создание приглашения: 201, затем 409 — после обоих новый запрос приглашений.
    inviteCreatedResponse(),
    jsonResponse([], 200),
    jsonResponse({ detail: 'Too many invites' }, 409),
    jsonResponse([INVITE], 200),
    // Отзыв: 204 — новый запрос приглашений.
    emptyResponse(204),
    jsonResponse([], 200),
    // Удаление участника: 204 — новые запросы участников и приглашений.
    emptyResponse(204),
    membersResponse([]),
    jsonResponse([], 200),
    // Отзыв с 404 — приглашения и список счетов.
    jsonResponse({ detail: 'Not Found' }, 404),
    jsonResponse([], 200),
    jsonResponse([], 200),
  );
  const { queryClient } = renderApp(<SharingProbe />, { signedIn: true });
  await waitFor(() => expect(requestedUrls(fetchMock)).toEqual([LIST]));
  const user = userEvent.setup();
  let step = fetchMock.mock.calls.length;

  // Пока окно закрыто (enabled: false) запросов участников и приглашений нет; ключи — с идентификатором счёта.
  expect(requestedUrls(fetchMock)).toEqual([LIST]);
  expect(getGetAccountsByAccountIdMembersQueryKey(ACCOUNT)).toEqual([MEMBERS]);
  expect(getGetAccountsByAccountIdInvitesQueryKey(ACCOUNT)).toEqual([INVITES]);
  expect(
    queryClient.getQueryData(getGetAccountsByAccountIdMembersQueryKey(ACCOUNT)),
  ).toBeUndefined();

  await user.click(screen.getByRole('button', { name: 'Включить' }));
  await waitFor(() =>
    expect(screen.getByRole('status', { name: 'Ключ участников' })).toHaveTextContent('[]'),
  );
  expect(calls(fetchMock, step)).toEqual([`GET ${MEMBERS}`, `GET ${INVITES}`]);
  step = fetchMock.mock.calls.length;

  await user.click(screen.getByRole('button', { name: 'Создать приглашение' }));
  await waitFor(() => expect(fetchMock.mock.calls.length).toBe(step + 2));
  expect(calls(fetchMock, step)).toEqual([`POST ${INVITES}`, `GET ${INVITES}`]);
  step = fetchMock.mock.calls.length;

  await user.click(screen.getByRole('button', { name: 'Создать приглашение' }));
  await waitFor(() => expect(fetchMock.mock.calls.length).toBe(step + 2));
  expect(calls(fetchMock, step)).toEqual([`POST ${INVITES}`, `GET ${INVITES}`]);
  step = fetchMock.mock.calls.length;

  await user.click(screen.getByRole('button', { name: 'Отозвать' }));
  await waitFor(() => expect(fetchMock.mock.calls.length).toBe(step + 2));
  expect(calls(fetchMock, step)).toEqual([`DELETE ${INVITES}/${INVITE.id}`, `GET ${INVITES}`]);
  step = fetchMock.mock.calls.length;

  await user.click(screen.getByRole('button', { name: 'Удалить участника' }));
  await waitFor(() => expect(fetchMock.mock.calls.length).toBe(step + 3));
  expect(calls(fetchMock, step)).toEqual([
    `DELETE ${MEMBERS}/u-2`,
    `GET ${MEMBERS}`,
    `GET ${INVITES}`,
  ]);
  step = fetchMock.mock.calls.length;

  await user.click(screen.getByRole('button', { name: 'Отозвать' }));
  await waitFor(() => expect(fetchMock.mock.calls.length).toBe(step + 3));
  expect(calls(fetchMock, step)).toEqual([
    `DELETE ${INVITES}/${INVITE.id}`,
    `GET ${INVITES}`,
    `GET ${LIST}`,
  ]);
  expect(requestedUrls(fetchMock).every((url) => url.startsWith('/api/'))).toBe(true);
});
