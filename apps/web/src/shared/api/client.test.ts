import {
  deleteAccountsByAccountId,
  deleteAccountsByAccountIdInvitesByInviteId,
  deleteAccountsByAccountIdMembersByUserId,
  deleteOperationsByOperationId,
  getAccounts,
  getAccountsByAccountIdBalances,
  getAccountsByAccountIdInvites,
  getAccountsByAccountIdMembers,
  getAccountsByAccountIdOperations,
  getGetAccountsByAccountIdBalancesQueryKey,
  getGetAccountsByAccountIdInvitesQueryKey,
  getGetAccountsQueryKey,
  getGetHealthQueryKey,
  getGetHealthUrl,
  getGetMeQueryKey,
  getGetMeUrl,
  getHealth,
  getMe,
  getPostAuthDevUrl,
  getPostAuthTelegramPollUrl,
  getPostAuthTelegramUrl,
  patchAccountsByAccountId,
  patchOperationsByOperationId,
  postAccounts,
  postAccountsByAccountIdInvites,
  postAccountsByAccountIdOperations,
  postAuthDev,
  postAuthTelegram,
  postAuthTelegramPoll,
  postInvitesJoin,
  postOperationsByOperationIdTransition,
  useDeleteAccountsByAccountId,
  useDeleteAccountsByAccountIdInvitesByInviteId,
  useDeleteAccountsByAccountIdMembersByUserId,
  useDeleteOperationsByOperationId,
  useGetAccounts,
  useGetAccountsByAccountIdBalances,
  useGetAccountsByAccountIdInvites,
  useGetAccountsByAccountIdMembers,
  useGetAccountsByAccountIdOperations,
  useGetHealth,
  useGetMe,
  usePatchAccountsByAccountId,
  usePatchOperationsByOperationId,
  usePostAccounts,
  usePostAccountsByAccountIdInvites,
  usePostAccountsByAccountIdOperations,
  usePostAuthDev,
  usePostAuthTelegram,
  usePostAuthTelegramPoll,
  usePostInvitesJoin,
  usePostOperationsByOperationIdTransition,
} from './generated';
import type {
  AccountResponse,
  HealthResponse,
  LoginRequestResponse,
  OperationResponse,
  TokenResponse,
  UserResponse,
} from './generated/model';

const healthy: HealthResponse = { status: 'ok', database: 'ok' };

const user: UserResponse = {
  id: '5b0c1c8e-6b1e-4a3a-9f6a-2a6a0c9f7c1a',
  name: 'Тест',
  telegram_id: 42,
};
const token: TokenResponse = {
  access_token: 't1',
  expires_in: 604800,
  token_type: 'Bearer',
  user,
};
const loginRequest: LoginRequestResponse = {
  login_token: 't',
  secret: 's',
  deep_link: 'https://t.me/budgen_test_bot?start=t',
  expires_in: 300,
};

const jsonResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const stubFetch = () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('сгенерированный клиент', () => {
  it('хук и функции именуются по operationId', () => {
    expect(typeof useGetHealth).toBe('function');
    expect(typeof getHealth).toBe('function');
    expect(getGetHealthQueryKey()).toEqual(['/api/health']);
  });

  it('адрес запроса — относительный путь из контракта', () => {
    expect(getGetHealthUrl()).toBe('/api/health');
  });

  it('вызов getHealth() выполняет GET /api/health через точку отправки', async () => {
    const responseHeaders = new Headers({
      'content-type': 'application/json',
      'x-request-id': 'r-1',
    });
    const fetchMock = stubFetch().mockResolvedValue(
      new Response(JSON.stringify(healthy), { status: 200, headers: responseHeaders }),
    );

    const result = await getHealth();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/health');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
    expect(result.data).toEqual<HealthResponse>({ status: 'ok', database: 'ok' });
    expect(result.status).toBe(200);
    expect(result.headers.get('x-request-id')).toBe('r-1');
  });

  it('ошибка запроса приходит объектом ApiError из точки отправки', async () => {
    stubFetch().mockResolvedValue(
      new Response(JSON.stringify({ status: 'degraded', database: 'unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const error: unknown = await getHealth().catch((reason: unknown) => reason);

    expect(error).toMatchObject({ name: 'ApiError', kind: 'http', status: 503 });
  });
});

describe('сгенерированный клиент: операции входа и текущего пользователя', () => {
  it('хуки операций — функции', () => {
    expect(typeof usePostAuthTelegram).toBe('function');
    expect(typeof usePostAuthTelegramPoll).toBe('function');
    expect(typeof usePostAuthDev).toBe('function');
    expect(typeof useGetMe).toBe('function');
  });

  it('адреса — относительные пути контракта, ключ запроса текущего пользователя — /api/me', () => {
    expect(getPostAuthTelegramUrl()).toBe('/api/auth/telegram');
    expect(getPostAuthTelegramPollUrl()).toBe('/api/auth/telegram/poll');
    expect(getPostAuthDevUrl()).toBe('/api/auth/dev');
    expect(getGetMeUrl()).toBe('/api/me');
    expect(getGetMeQueryKey()).toEqual(['/api/me']);
  });

  it('postAuthTelegram отправляет POST /api/auth/telegram без тела и возвращает запрос на вход', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse(loginRequest, 200));

    const result = await postAuthTelegram();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/auth/telegram');
    expect(init?.method).toBe('POST');
    // Тела нет — нет и заголовка содержимого.
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has('content-type')).toBe(false);
    expect(result.data).toEqual<LoginRequestResponse>(loginRequest);
    expect(result.status).toBe(200);
  });

  it('postAuthTelegramPoll отправляет POST /api/auth/telegram/poll с JSON-телом {login_token, secret}', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse(token, 200));

    const result = await postAuthTelegramPoll({ login_token: 't', secret: 's' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/auth/telegram/poll');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(init?.body).toBe(JSON.stringify({ login_token: 't', secret: 's' }));
    expect(result.data).toEqual<TokenResponse>(token);
    expect(result.status).toBe(200);
  });

  it('postAuthTelegramPoll: ответ 202 ожидания различается по коду статуса — данные те же, что прислал сервер', async () => {
    stubFetch().mockResolvedValue(jsonResponse({ status: 'pending' }, 202));

    const result = await postAuthTelegramPoll({ login_token: 't', secret: 's' });

    expect(result.status).toBe(202);
    // Orval типизирует данные при любом коде успеха как TokenResponse: экран различает по коду и наличию access_token.
    expect(result.data).toEqual({ status: 'pending' });
    expect('access_token' in result.data).toBe(false);
  });

  it('postAuthDev отправляет POST /api/auth/dev с телом {telegram_id, name}', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse(token, 200));

    await postAuthDev({ telegram_id: 42, name: 'Тест' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/auth/dev');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(init?.body).toBe(JSON.stringify({ telegram_id: 42, name: 'Тест' }));
  });

  it('getMe выполняет GET /api/me и возвращает пользователя из тела ответа', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse(user, 200));

    const result = await getMe();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/me');
    expect(init?.method).toBe('GET');
    expect(result.data).toEqual<UserResponse>(user);
    expect(result.status).toBe(200);
  });
});

describe('сгенерированный клиент: операции счетов', () => {
  it('хуки операций счетов — функции; ключ списка — /api/accounts', () => {
    expect(typeof useGetAccounts).toBe('function');
    expect(typeof usePostAccounts).toBe('function');
    expect(typeof usePatchAccountsByAccountId).toBe('function');
    expect(typeof useDeleteAccountsByAccountId).toBe('function');
    expect(getGetAccountsQueryKey()).toEqual(['/api/accounts']);
  });

  it('операции счетов идут по адресам контракта: GET и POST /api/accounts, PATCH и DELETE /api/accounts/<id>', async () => {
    const account: AccountResponse = {
      id: '0b4f1a2e-6c3d-4e5f-8a7b-9c0d1e2f3a4b',
      name: 'Наличные',
      role: 'owner',
      created_at: '2026-12-01T10:00:00Z',
    };
    const listResponse = () =>
      new Response(JSON.stringify([account]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const listFetch = stubFetch().mockResolvedValue(listResponse());
    const list = await getAccounts();
    expect(listFetch.mock.calls[0]?.[0]).toBe('/api/accounts');
    expect(listFetch.mock.calls[0]?.[1]?.method).toBe('GET');
    expect(list.data).toEqual<AccountResponse[]>([account]);
    expect(list.status).toBe(200);
    expect(list.headers.get('content-type')).toBe('application/json');

    const createFetch = stubFetch().mockResolvedValue(jsonResponse(account, 201));
    await postAccounts({ name: 'Наличные' });
    const [createUrl, createInit] = createFetch.mock.calls[0] ?? [];
    expect(createUrl).toBe('/api/accounts');
    expect(createInit?.method).toBe('POST');
    expect(new Headers(createInit?.headers).get('content-type')).toBe('application/json');
    expect(createInit?.body).toBe(JSON.stringify({ name: 'Наличные' }));

    const renameFetch = stubFetch().mockResolvedValue(jsonResponse(account, 200));
    await patchAccountsByAccountId(account.id, { name: 'Карта' });
    expect(renameFetch.mock.calls[0]?.[0]).toBe(`/api/accounts/${account.id}`);
    expect(renameFetch.mock.calls[0]?.[1]?.method).toBe('PATCH');

    const deleteFetch = stubFetch().mockResolvedValue(new Response(null, { status: 204 }));
    await deleteAccountsByAccountId(account.id);
    expect(deleteFetch.mock.calls[0]?.[0]).toBe(`/api/accounts/${account.id}`);
    expect(deleteFetch.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });
});

describe('сгенерированный клиент: операции совместного доступа', () => {
  it('хуки — функции; присоединение — POST /api/invites/join с JSON-телом {token}; приглашения и участники — по адресам контракта', async () => {
    expect(typeof usePostAccountsByAccountIdInvites).toBe('function');
    expect(typeof useGetAccountsByAccountIdInvites).toBe('function');
    expect(typeof useDeleteAccountsByAccountIdInvitesByInviteId).toBe('function');
    expect(typeof useGetAccountsByAccountIdMembers).toBe('function');
    expect(typeof useDeleteAccountsByAccountIdMembersByUserId).toBe('function');
    expect(typeof usePostInvitesJoin).toBe('function');
    expect(getGetAccountsByAccountIdInvitesQueryKey('<id>')).toEqual([
      '/api/accounts/<id>/invites',
    ]);

    const account: AccountResponse = {
      id: 'c8e1d2c3-b4a5-4968-8777-665544332211',
      name: 'Семейный',
      role: 'member',
      created_at: '2026-12-03T10:00:00Z',
    };
    const lastCall = (fetchMock: { mock: { calls: unknown[][] } }) => {
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
      return { url, init };
    };

    // Присоединение: токен — только телом запроса.
    const joinFetch = stubFetch().mockResolvedValue(jsonResponse(account, 200));
    const result = await postInvitesJoin({ token: 't' });
    const join = lastCall(joinFetch);
    expect(join.url).toBe('/api/invites/join');
    expect(join.init?.method).toBe('POST');
    expect(new Headers(join.init?.headers).get('content-type')).toBe('application/json');
    expect(join.init?.body).toBe('{"token":"t"}');
    expect(result.data).toEqual<AccountResponse>(account);
    expect(result.status).toBe(200);

    // Создание приглашения: POST без тела.
    const createFetch = stubFetch().mockResolvedValue(
      jsonResponse(
        {
          id: '<invite>',
          token: 't',
          created_at: '2026-12-20T10:00:00Z',
          expires_at: '2026-12-27T10:00:00Z',
        },
        201,
      ),
    );
    await postAccountsByAccountIdInvites('<id>');
    const create = lastCall(createFetch);
    expect(create.url).toBe('/api/accounts/<id>/invites');
    expect(create.init?.method).toBe('POST');
    expect(create.init?.body).toBeUndefined();

    const listFetch = stubFetch().mockResolvedValue(jsonResponse([], 200));
    await getAccountsByAccountIdInvites('<id>');
    expect(lastCall(listFetch)).toMatchObject({
      url: '/api/accounts/<id>/invites',
      init: { method: 'GET' },
    });

    const revokeFetch = stubFetch().mockResolvedValue(new Response(null, { status: 204 }));
    await deleteAccountsByAccountIdInvitesByInviteId('<id>', '<invite>');
    const revoke = lastCall(revokeFetch);
    expect(revoke.url).toBe('/api/accounts/<id>/invites/<invite>');
    expect(revoke.init?.method).toBe('DELETE');

    const membersFetch = stubFetch().mockResolvedValue(jsonResponse([], 200));
    await getAccountsByAccountIdMembers('<id>');
    expect(lastCall(membersFetch)).toMatchObject({
      url: '/api/accounts/<id>/members',
      init: { method: 'GET' },
    });

    const removeFetch = stubFetch().mockResolvedValue(new Response(null, { status: 204 }));
    await deleteAccountsByAccountIdMembersByUserId('<id>', '<user>');
    const remove = lastCall(removeFetch);
    expect(remove.url).toBe('/api/accounts/<id>/members/<user>');
    expect(remove.init?.method).toBe('DELETE');
  });
});

describe('сгенерированный клиент: операции счёта', () => {
  it('операции счёта: хуки — функции; список, итоги, создание, изменение, удаление и переход — по адресам контракта', async () => {
    expect(typeof useGetAccountsByAccountIdOperations).toBe('function');
    expect(typeof useGetAccountsByAccountIdBalances).toBe('function');
    expect(typeof usePostAccountsByAccountIdOperations).toBe('function');
    expect(typeof usePatchOperationsByOperationId).toBe('function');
    expect(typeof useDeleteOperationsByOperationId).toBe('function');
    expect(typeof usePostOperationsByOperationIdTransition).toBe('function');
    expect(getGetAccountsByAccountIdBalancesQueryKey('<id>')).toEqual([
      '/api/accounts/<id>/balances',
    ]);

    const lastCall = (fetchMock: { mock: { calls: unknown[][] } }) => {
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
      return { url, init };
    };

    const operation: OperationResponse = {
      id: '<op>',
      amount: '1.00',
      type: 'expense',
      description: null,
      date: null,
      group: 'candidate',
      created_at: '2026-12-20T10:00:00Z',
    };

    // Список вкладки: группа — параметром строки запроса, Accept — из точки отправки.
    const listFetch = stubFetch().mockResolvedValue(jsonResponse([], 200));
    const list = await getAccountsByAccountIdOperations('<id>', { group: 'planned' });
    const listCall = lastCall(listFetch);
    expect(listFetch).toHaveBeenCalledTimes(1);
    expect(listCall.url).toBe('/api/accounts/<id>/operations?group=planned');
    expect(listCall.init?.method).toBe('GET');
    expect(new Headers(listCall.init?.headers).get('accept')).toBe('application/json');
    expect(list.status).toBe(200);

    // Итоги счёта.
    const balancesFetch = stubFetch().mockResolvedValue(
      jsonResponse({ balance: '-50.10', projected_balance: '-640.30' }, 200),
    );
    await getAccountsByAccountIdBalances('<id>');
    expect(lastCall(balancesFetch)).toMatchObject({
      url: '/api/accounts/<id>/balances',
      init: { method: 'GET' },
    });

    // Создание: тело — JSON.
    const createFetch = stubFetch().mockResolvedValue(jsonResponse(operation, 201));
    const created = await postAccountsByAccountIdOperations('<id>', {
      amount: '1.00',
      type: 'expense',
      group: 'candidate',
    });
    const createCall = lastCall(createFetch);
    expect(createCall.url).toBe('/api/accounts/<id>/operations');
    expect(createCall.init?.method).toBe('POST');
    expect(new Headers(createCall.init?.headers).get('content-type')).toBe('application/json');
    expect(createCall.init?.body).toBe(
      JSON.stringify({ amount: '1.00', type: 'expense', group: 'candidate' }),
    );
    expect(created.data).toEqual<OperationResponse>(operation);
    expect(created.status).toBe(201);

    // Изменение: PATCH /api/operations/<op>.
    const updateFetch = stubFetch().mockResolvedValue(jsonResponse(operation, 200));
    await patchOperationsByOperationId('<op>', { amount: '2.00' });
    expect(lastCall(updateFetch)).toMatchObject({
      url: '/api/operations/<op>',
      init: { method: 'PATCH' },
    });

    // Удаление: DELETE /api/operations/<op>.
    const deleteFetch = stubFetch().mockResolvedValue(new Response(null, { status: 204 }));
    await deleteOperationsByOperationId('<op>');
    expect(lastCall(deleteFetch)).toMatchObject({
      url: '/api/operations/<op>',
      init: { method: 'DELETE' },
    });

    // Переход: тело — только цель.
    const transitionFetch = stubFetch().mockResolvedValue(jsonResponse(operation, 200));
    await postOperationsByOperationIdTransition('<op>', { to: 'planned' });
    const transitionCall = lastCall(transitionFetch);
    expect(transitionCall.url).toBe('/api/operations/<op>/transition');
    expect(transitionCall.init?.method).toBe('POST');
    expect(transitionCall.init?.body).toBe('{"to":"planned"}');
  });
});
