import { screen, waitFor } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';

import {
  getGetAccountsByAccountIdBalancesQueryKey,
  getGetAccountsByAccountIdOperationsQueryKey,
} from '../../shared/api/generated';
import { CASH, accountsResponse } from '../../test/accounts';
import { emptyResponse, jsonResponse, requestedUrls, stubFetch } from '../../test/auth';
import {
  GROCERIES,
  PLANNED,
  REPAIR,
  balancesResponse,
  operationsResponse,
} from '../../test/operations';
import { renderApp } from '../../test/render';
import { useAccounts } from '../accounts/useAccounts';
import {
  useAccountBalances,
  useAccountOperations,
  useCreateOperation,
  useDeleteOperation,
  useTransitionOperation,
  useUpdateOperation,
} from './useOperations';

const ACCOUNT = CASH.id;
const LIST = '/api/accounts';
const OPERATIONS = `/api/accounts/${ACCOUNT}/operations`;
const TAB = `${OPERATIONS}?group=planned`;
const BALANCES = `/api/accounts/${ACCOUNT}/balances`;
const TAB_GROUP = { group: 'planned' } as const;

/** Щуп: запросы экрана активны, кнопки вызывают каждое изменение. */
function OperationsProbe() {
  const queryClient = useQueryClient();
  // Список счетов активен, как на экране счёта: после 404 он перезапрашивается.
  useAccounts();
  useAccountOperations(ACCOUNT, 'planned');
  useAccountBalances(ACCOUNT);
  const create = useCreateOperation(ACCOUNT);
  const update = useUpdateOperation(ACCOUNT);
  const remove = useDeleteOperation(ACCOUNT);
  const transition = useTransitionOperation(ACCOUNT);
  return (
    <>
      <output aria-label="Ключ операций">
        {JSON.stringify(
          queryClient.getQueryData(getGetAccountsByAccountIdOperationsQueryKey(ACCOUNT, TAB_GROUP))
            ?.data,
        )}
      </output>
      <output aria-label="Ключ итогов">
        {JSON.stringify(
          queryClient.getQueryData(getGetAccountsByAccountIdBalancesQueryKey(ACCOUNT))?.data,
        )}
      </output>
      <button
        onClick={() =>
          create.mutate({
            accountId: ACCOUNT,
            data: { amount: '1.00', type: 'expense', group: 'candidate' },
          })
        }
      >
        Создать операцию
      </button>
      <button
        onClick={() => update.mutate({ operationId: GROCERIES.id, data: { amount: '1500.00' } })}
      >
        Изменить операцию
      </button>
      <button onClick={() => remove.mutate({ operationId: GROCERIES.id })}>Удалить операцию</button>
      <button
        onClick={() => transition.mutate({ operationId: REPAIR.id, data: { to: 'purchased' } })}
      >
        Перевести операцию
      </button>
    </>
  );
}

type FetchMock = ReturnType<typeof stubFetch>;

const calls = (fetchMock: FetchMock, from: number): string[] =>
  fetchMock.mock.calls.slice(from).map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`);

const notFound = () => jsonResponse({ detail: 'Not Found' }, 404);

it('ключ списка — с параметром группы, без него — префикс всех вкладок; изменения обновляют списки и итоги, 404 — ещё и список счетов, 422 перехода — без него, 502 — без обновления', async () => {
  const fetchMock = stubFetch(
    // Запросы щупа.
    accountsResponse([]),
    operationsResponse(PLANNED),
    balancesResponse(),
    // Создание: 201 — новые запросы списка и итогов.
    jsonResponse(GROCERIES, 201),
    operationsResponse(PLANNED),
    balancesResponse(),
    // Изменение: 200 — то же.
    jsonResponse(GROCERIES, 200),
    operationsResponse(PLANNED),
    balancesResponse(),
    // Удаление: 204 — то же.
    emptyResponse(204),
    operationsResponse(PLANNED),
    balancesResponse(),
    // Переход: 200 — то же.
    jsonResponse({ ...REPAIR, group: 'purchased' }, 200),
    operationsResponse(PLANNED),
    balancesResponse(),
    // Создание с 404 — списки, итоги и список счетов.
    notFound(),
    operationsResponse(PLANNED),
    balancesResponse(),
    accountsResponse([]),
    // Изменение с 404 — то же.
    notFound(),
    operationsResponse(PLANNED),
    balancesResponse(),
    accountsResponse([]),
    // Удаление с 404 — то же.
    notFound(),
    operationsResponse(PLANNED),
    balancesResponse(),
    accountsResponse([]),
    // Переход с 404 — то же.
    notFound(),
    operationsResponse(PLANNED),
    balancesResponse(),
    accountsResponse([]),
    // Переход с 422 — списки и итоги, без списка счетов.
    jsonResponse({ detail: 'Иной переход' }, 422),
    operationsResponse(PLANNED),
    balancesResponse(),
    // Изменение с 502 — без новых запросов.
    emptyResponse(502),
  );
  const { queryClient } = renderApp(<OperationsProbe />, { signedIn: true });
  await waitFor(() =>
    expect(screen.getByRole('status', { name: 'Ключ итогов' })).toHaveTextContent('-640.30'),
  );

  // Ключ списка — с параметром группы; без параметра — префикс всех трёх вкладок.
  expect(getGetAccountsByAccountIdOperationsQueryKey('<id>', { group: 'planned' })).toEqual([
    '/api/accounts/<id>/operations',
    { group: 'planned' },
  ]);
  expect(getGetAccountsByAccountIdOperationsQueryKey('<id>')).toEqual([
    '/api/accounts/<id>/operations',
  ]);
  // Запросы лежат в кэше под этими ключами.
  expect(requestedUrls(fetchMock)).toEqual([LIST, TAB, BALANCES]);
  expect(
    queryClient.getQueryData(getGetAccountsByAccountIdOperationsQueryKey(ACCOUNT, TAB_GROUP))?.data,
  ).toEqual(PLANNED);
  expect(
    queryClient.getQueryData(getGetAccountsByAccountIdBalancesQueryKey(ACCOUNT))?.data,
  ).toEqual({ balance: '-50.10', projected_balance: '-640.30' });

  const user = userEvent.setup();
  const REFRESHED = [`GET ${TAB}`, `GET ${BALANCES}`];
  /** Нажимает кнопку действия и сверяет запросы, отправленные после нажатия. */
  const press = async (name: string, ...requests: string[]): Promise<void> => {
    const step = fetchMock.mock.calls.length;
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(step + requests.length));
    expect(calls(fetchMock, step)).toEqual(requests);
  };

  // Успех создания (201), изменения (200), удаления (204) и перехода (200) — новые запросы
  // списка и итогов; список счетов не трогается.
  await press('Создать операцию', `POST ${OPERATIONS}`, ...REFRESHED);
  await press('Изменить операцию', `PATCH /api/operations/${GROCERIES.id}`, ...REFRESHED);
  await press('Удалить операцию', `DELETE /api/operations/${GROCERIES.id}`, ...REFRESHED);
  await press('Перевести операцию', `POST /api/operations/${REPAIR.id}/transition`, ...REFRESHED);

  // 404 каждого действия — ещё и список счетов.
  const WITH_ACCOUNTS = [...REFRESHED, `GET ${LIST}`];
  await press('Создать операцию', `POST ${OPERATIONS}`, ...WITH_ACCOUNTS);
  await press('Изменить операцию', `PATCH /api/operations/${GROCERIES.id}`, ...WITH_ACCOUNTS);
  await press('Удалить операцию', `DELETE /api/operations/${GROCERIES.id}`, ...WITH_ACCOUNTS);
  await press(
    'Перевести операцию',
    `POST /api/operations/${REPAIR.id}/transition`,
    ...WITH_ACCOUNTS,
  );

  // 422 перехода — новые запросы списка и итогов, но не списка счетов.
  await press('Перевести операцию', `POST /api/operations/${REPAIR.id}/transition`, ...REFRESHED);
  expect(requestedUrls(fetchMock).filter((url) => url === LIST)).toHaveLength(5);

  // 502 на изменение — сервер операцию не изменил: новых запросов списка, итогов и списка
  // счетов нет. Обновление уходило бы в момент отказа, поэтому итог сверяется после того,
  // как изменение завершилось.
  const beforeFailure = fetchMock.mock.calls.length;
  await press('Изменить операцию', `PATCH /api/operations/${GROCERIES.id}`);
  await waitFor(() =>
    expect(queryClient.getMutationCache().findAll({ status: 'pending' })).toEqual([]),
  );
  expect(calls(fetchMock, beforeFailure)).toEqual([`PATCH /api/operations/${GROCERIES.id}`]);
});
