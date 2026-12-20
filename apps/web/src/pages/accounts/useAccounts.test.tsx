import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { getGetAccountsQueryKey } from '../../shared/api/generated';
import { CASH, CARD, OWNER_ACCOUNTS, accountsResponse } from '../../test/accounts';
import {
  emptyResponse,
  jsonResponse,
  requestedUrls,
  requestsTo,
  authorizationOf,
  stubFetch,
} from '../../test/auth';
import { renderApp } from '../../test/render';
import { useAccounts, useCreateAccount, useDeleteAccount, useRenameAccount } from './useAccounts';

const LIST = '/api/accounts';
const CASH_URL = `${LIST}/${CASH.id}`;

/** Запрос списка и три изменения: кнопки вызывают `mutate`, выходы печатают состояния. */
function AccountsProbe() {
  const accounts = useAccounts();
  const create = useCreateAccount();
  const rename = useRenameAccount();
  const remove = useDeleteAccount();
  return (
    <>
      <output aria-label="Статус списка">{accounts.status}</output>
      <output aria-label="Счета">
        {(accounts.data?.data ?? []).map((account) => account.name).join(',')}
      </output>
      <output aria-label="Создание">{create.status}</output>
      <output aria-label="Переименование">{rename.status}</output>
      <output aria-label="Удаление">{remove.status}</output>
      <button onClick={() => create.mutate({ data: { name: 'Наличные' } })}>Создать</button>
      <button onClick={() => rename.mutate({ accountId: CASH.id, data: { name: 'Карта' } })}>
        Переименовать
      </button>
      <button onClick={() => remove.mutate({ accountId: CASH.id })}>Удалить</button>
    </>
  );
}

type FetchMock = ReturnType<typeof stubFetch>;

const output = (name: string) => screen.getByRole('status', { name });
const listNames = () => output('Счета');

const renderProbe = (queryClient?: QueryClient) =>
  renderApp(<AccountsProbe />, { signedIn: true, queryClient });

/** Дожидалась ли очередь запросов: событий диспетчера и таймеров после неё больше нет. */
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const methods = (fetchMock: FetchMock): string[] =>
  fetchMock.mock.calls.map(([, init]) => init?.method ?? 'GET');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('запрос списка счетов', () => {
  it('после монтирования отправлен ровно один GET /api/accounts с Authorization: Bearer; запрос лежит в кэше под ключом списка', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
    const { queryClient } = renderProbe();

    await waitFor(() => expect(listNames()).toHaveTextContent('Наличные,Карта'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(LIST);
    expect(init?.method).toBe('GET');
    expect(authorizationOf(init)).toMatch(/^Bearer \S+$/);
    expect(queryClient.getQueryState(getGetAccountsQueryKey())).toMatchObject({
      status: 'success',
      fetchStatus: 'idle',
      data: { data: OWNER_ACCOUNTS, status: 200 },
    });
  });
});

describe('изменения счёта обновляют список недействительностью записи кэша', () => {
  it('создание: GET, POST /api/accounts с телом {"name":"Наличные"}, после ответа 201 — новый GET /api/accounts', async () => {
    const fetchMock = stubFetch(
      accountsResponse([]),
      jsonResponse(CASH, 201),
      accountsResponse([CASH]),
    );
    renderProbe();
    await waitFor(() => expect(output('Статус списка')).toHaveTextContent('success'));
    expect(listNames().textContent).toBe('');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Создать' }));

    await waitFor(() => expect(listNames()).toHaveTextContent('Наличные'));
    expect(requestedUrls(fetchMock)).toEqual([LIST, LIST, LIST]);
    expect(methods(fetchMock)).toEqual(['GET', 'POST', 'GET']);
    const [postUrl, postInit] = requestsTo(fetchMock, LIST)[1] ?? [];
    expect(postUrl).toBe(LIST);
    expect(postInit?.body).toBe(JSON.stringify({ name: 'Наличные' }));
    expect(authorizationOf(postInit)).toMatch(/^Bearer /);
  });

  it('переименование: PATCH /api/accounts/<id> с телом {"name":"Карта"}, затем GET /api/accounts', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      jsonResponse({ ...CASH, name: 'Карта' }, 200),
      accountsResponse([{ ...CASH, name: 'Карта' }, CARD]),
    );
    renderProbe();
    await waitFor(() => expect(listNames()).toHaveTextContent('Наличные,Карта'));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Переименовать' }));

    await waitFor(() => expect(listNames()).toHaveTextContent('Карта,Карта'));
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([LIST, CASH_URL, LIST]);
    expect(methods(fetchMock)).toEqual(['GET', 'PATCH', 'GET']);
    expect(requestsTo(fetchMock, CASH_URL)[0]?.[1]?.body).toBe(JSON.stringify({ name: 'Карта' }));
  });

  it('удаление: DELETE /api/accounts/<id>, затем GET /api/accounts', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      emptyResponse(204),
      accountsResponse([CARD]),
    );
    renderProbe();
    await waitFor(() => expect(listNames()).toHaveTextContent('Наличные,Карта'));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Удалить' }));

    await waitFor(() => expect(listNames()).toHaveTextContent('Карта'));
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([LIST, CASH_URL, LIST]);
    expect(methods(fetchMock)).toEqual(['GET', 'DELETE', 'GET']);
  });
});

describe('неудачное изменение не трогает список', () => {
  it.each([
    ['сетевой сбой', new TypeError('Failed to fetch')],
    ['ответ 422', jsonResponse({ detail: [] }, 422)],
  ])('%s при создании: нового GET нет, показанные счета прежние', async (_name, outcome) => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS), outcome);
    renderProbe();
    await waitFor(() => expect(listNames()).toHaveTextContent('Наличные,Карта'));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Создать' }));

    await waitFor(() => expect(output('Создание')).toHaveTextContent('error'));
    await settle();
    expect(requestedUrls(fetchMock)).toEqual([LIST, LIST]);
    expect(methods(fetchMock)).toEqual(['GET', 'POST']);
    expect(listNames()).toHaveTextContent('Наличные,Карта');
    expect(output('Статус списка')).toHaveTextContent('success');
  });

  it('ответ 404 при переименовании: список запрошен заново — счёт больше недоступен', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      jsonResponse({ detail: 'Not Found' }, 404),
      accountsResponse([CARD]),
    );
    renderProbe();
    await waitFor(() => expect(listNames()).toHaveTextContent('Наличные,Карта'));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Переименовать' }));

    await waitFor(() => expect(output('Переименование')).toHaveTextContent('error'));
    await waitFor(() => expect(listNames()).toHaveTextContent('Карта'));
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([LIST, CASH_URL, LIST]);
    expect(methods(fetchMock)).toEqual(['GET', 'PATCH', 'GET']);
  });
});

describe('неудачное обновление списка', () => {
  it('после успешной мутации и ответа 502 без тела на обновление: запрос списка в состоянии error с прежними данными', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      jsonResponse(CASH, 201),
      emptyResponse(502),
    );
    const { queryClient } = renderProbe();
    await waitFor(() => expect(output('Статус списка')).toHaveTextContent('success'));
    expect(listNames()).toHaveTextContent('Наличные,Карта');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Создать' }));

    await waitFor(() =>
      expect(queryClient.getQueryState(getGetAccountsQueryKey())).toMatchObject({
        status: 'error',
        fetchStatus: 'idle',
      }),
    );
    expect(queryClient.getQueryState(getGetAccountsQueryKey())?.data).toMatchObject({
      data: OWNER_ACCOUNTS,
    });
    expect(output('Создание')).toHaveTextContent('success');
    expect(listNames()).toHaveTextContent('Наличные,Карта');
    expect(requestedUrls(fetchMock)).toEqual([LIST, LIST, LIST]);
  });
});
