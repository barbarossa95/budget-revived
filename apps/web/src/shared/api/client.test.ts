import {
  deleteAccountsByAccountId,
  getAccounts,
  getGetAccountsQueryKey,
  getGetHealthQueryKey,
  getGetHealthUrl,
  getGetMeQueryKey,
  getGetMeUrl,
  getHealth,
  getMe,
  getPostAuthDevUrl,
  getPostAuthTelegramUrl,
  patchAccountsByAccountId,
  postAccounts,
  postAuthDev,
  postAuthTelegram,
  useDeleteAccountsByAccountId,
  useGetAccounts,
  useGetHealth,
  useGetMe,
  usePatchAccountsByAccountId,
  usePostAccounts,
  usePostAuthDev,
  usePostAuthTelegram,
} from './generated';
import type {
  AccountResponse,
  HealthResponse,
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
    expect(typeof usePostAuthDev).toBe('function');
    expect(typeof useGetMe).toBe('function');
  });

  it('адреса — относительные пути контракта, ключ запроса текущего пользователя — /api/me', () => {
    expect(getPostAuthTelegramUrl()).toBe('/api/auth/telegram');
    expect(getPostAuthDevUrl()).toBe('/api/auth/dev');
    expect(getGetMeUrl()).toBe('/api/me');
    expect(getGetMeQueryKey()).toEqual(['/api/me']);
  });

  it('postAuthTelegram отправляет POST /api/auth/telegram с JSON-телом {init_data}', async () => {
    const fetchMock = stubFetch().mockResolvedValue(jsonResponse(token, 200));

    const result = await postAuthTelegram({ init_data: 'a=b' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/auth/telegram');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(init?.body).toBe(JSON.stringify({ init_data: 'a=b' }));
    expect(result.data).toEqual<TokenResponse>(token);
    expect(result.status).toBe(200);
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
