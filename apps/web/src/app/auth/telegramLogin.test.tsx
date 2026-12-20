import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { getGetMeQueryKey } from '../../shared/api/generated';
import type { TokenResponse } from '../../shared/api/generated/model';
import { ApiError, REQUEST_TIMEOUT_MS } from '../../shared/api/mutator';
import { tokenStorage } from '../../shared/auth/tokenStorage';
import { getTelegramInitData } from '../../shared/telegram/telegramBridge';
import {
  IVAN,
  TEST_INIT_DATA,
  advanceTimers,
  authorizationOf,
  emptyResponse,
  jsonResponse,
  renderAuth,
  requestsTo,
  requestedUrls,
  shownStatuses,
  statusOutput,
  stubFetch,
  unauthorized,
  userOutput,
  waitStatus,
  waitUser,
} from '../../test/auth';

const TOKEN: TokenResponse = {
  access_token: 't1',
  expires_in: 604800,
  token_type: 'Bearer',
  user: IVAN,
};

const LOGIN = '/api/auth/telegram';
const ME = '/api/me';
const TOKEN_KEY = 'budgen.access_token';

const storedToken = () => window.localStorage.getItem(TOKEN_KEY);

/** Окружение Telegram: мост отдаёт данные входа. */
const inTelegram = () => vi.mocked(getTelegramInitData).mockReturnValue(TEST_INIT_DATA);

afterEach(() => {
  // В файле есть и Telegram-, и браузерные случаи: заглушке возвращается умолчание (обычный браузер).
  vi.mocked(getTelegramInitData).mockReturnValue(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('автоматический вход в Telegram', () => {
  it('Запуск без токена: сразу (синхронно) authenticating, один POST /api/auth/telegram с телом {init_data} и без Authorization', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200));

    const { latest, shown } = renderAuth();

    expect(statusOutput()).toHaveTextContent('authenticating');
    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1));

    const [url, init] = requestsTo(fetchMock, LOGIN)[0] ?? [];
    expect(url).toBe(LOGIN);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(authorizationOf(init)).toBeNull();
    expect(init?.body).toBe(JSON.stringify({ init_data: TEST_INIT_DATA }));
    // Первый показанный статус — уже «вход» (с первого кадра, без экрана «Вход»).
    expect(shown[0]).toBe('authenticating/startup');
    expect(latest.auth?.initData).toBe(TEST_INIT_DATA);
  });

  it('Ответ 200: токен записан под budgen.access_token, отправлен GET /api/me с заголовком, authenticated с пользователем из ответа', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200));

    const { latest } = renderAuth();

    await waitUser();

    expect(requestedUrls(fetchMock)).toEqual([LOGIN, ME]);
    expect(storedToken()).toBe('t1');
    expect(authorizationOf(requestsTo(fetchMock, ME)[0]?.[1])).toBe('Bearer t1');
    expect(statusOutput()).toHaveTextContent('authenticated');
    expect(latest.auth).toMatchObject({ status: 'authenticated', user: IVAN });
  });

  it('Вход ответил 200, а ответ на запрос пользователя ещё не получен: показан «вход» (authenticating)', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(TOKEN, 200), 'hang');

    renderAuth();

    await waitFor(() => expect(requestsTo(fetchMock, ME)).toHaveLength(1));

    expect(storedToken()).toBe('t1');
    expect(statusOutput()).toHaveTextContent('authenticating');
    expect(userOutput()).toHaveTextContent('нет');
  });

  it('Сохранённый токен отклонён ответом 401: автоматически отправлен один запрос входа, при ответе 200 приложение открыто', async () => {
    inTelegram();
    tokenStorage.set('t-old');
    const fetchMock = stubFetch(unauthorized(), jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200));

    const { latest, shown } = renderAuth();

    await waitUser();

    expect(requestedUrls(fetchMock)).toEqual([ME, LOGIN, ME]);
    expect(authorizationOf(requestsTo(fetchMock, ME)[0]?.[1])).toBe('Bearer t-old');
    expect(authorizationOf(requestsTo(fetchMock, LOGIN)[0]?.[1])).toBeNull();
    expect(storedToken()).toBe('t1');
    expect(latest.auth).toMatchObject({ status: 'authenticated', user: IVAN });
    // Экран отказа не показывался: сессия восстановлена без участия пользователя.
    expect(shownStatuses(shown, 'anonymous')).toEqual([]);
  });

  it('Зависший запрос входа: через 25 секунд anonymous с ошибкой ApiError network, токена нет; повторный запрос до ответа не отправляется', async () => {
    vi.useFakeTimers();
    inTelegram();
    const fetchMock = stubFetch('hang');

    const { latest } = renderAuth();
    await advanceTimers(0);

    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
    expect(statusOutput()).toHaveTextContent('authenticating');

    // Повторный вызов входа во время запроса (двойное нажатие) — без второго запроса.
    act(() => latest.auth?.login());
    await advanceTimers(REQUEST_TIMEOUT_MS - 1);
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
    expect(statusOutput()).toHaveTextContent('authenticating');

    await advanceTimers(1);
    // Уведомление о результате мутации приходит следующим тиком диспетчера запросов.
    await advanceTimers(1);

    expect(statusOutput()).toHaveTextContent('anonymous');
    expect(latest.auth?.error).toBeInstanceOf(ApiError);
    expect(latest.auth?.error).toMatchObject({ kind: 'network', status: null, timedOut: true });
    expect(storedToken()).toBeNull();
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
  });

  it('Запущено в обычном браузере: запросов к /api/auth/telegram нет', () => {
    expect(getTelegramInitData()).toBeNull();
    const fetchMock = stubFetch();

    const { latest } = renderAuth();

    expect(statusOutput()).toHaveTextContent('anonymous');
    expect(latest.auth).toMatchObject({ status: 'anonymous', initData: null, cause: 'startup' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('отказ входа в Telegram', () => {
  it('Ответ 401: anonymous, error — ApiError 401, токена нет, запросов /api/me нет', async () => {
    inTelegram();
    const fetchMock = stubFetch(unauthorized());

    const { latest } = renderAuth();

    await waitStatus('anonymous');

    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
    expect(requestsTo(fetchMock, ME)).toHaveLength(0);
    expect(storedToken()).toBeNull();
    expect(latest.auth).toMatchObject({
      status: 'anonymous',
      user: null,
      cause: 'login-failed',
      initData: TEST_INIT_DATA,
    });
    expect(latest.auth?.error).toBeInstanceOf(ApiError);
    expect(latest.auth?.error).toMatchObject({ kind: 'http', status: 401 });
  });

  it.each([
    ['сетевой сбой', () => new TypeError('Failed to fetch'), { kind: 'network', status: null }],
    ['502 без тела', () => emptyResponse(502), { kind: 'http', status: 502 }],
  ])(
    '%s: anonymous с соответствующей ошибкой, токена нет',
    async (_name, outcome, expectedError) => {
      inTelegram();
      const fetchMock = stubFetch(outcome());

      const { latest } = renderAuth();

      await waitStatus('anonymous');

      expect(latest.auth).toMatchObject({ status: 'anonymous', cause: 'login-failed', user: null });
      expect(latest.auth?.error).toBeInstanceOf(ApiError);
      expect(latest.auth?.error).toMatchObject(expectedError);
      expect(storedToken()).toBeNull();
      expect(requestsTo(fetchMock, ME)).toHaveLength(0);
    },
  );

  it('login() после отказа отправляет второй запрос к /api/auth/telegram', async () => {
    inTelegram();
    const fetchMock = stubFetch(unauthorized(), jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200));
    renderAuth();
    await waitStatus('anonymous');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Повторить' }));

    await waitUser();
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(2);
    expect(fetchMock.mock.calls.filter(([, init]) => authorizationOf(init) !== null)).toHaveLength(
      1,
    );
    expect(storedToken()).toBe('t1');
  });

  it('Двойной вызов login() в одном тике после отказа: один повторный запрос, а не два', async () => {
    inTelegram();
    const fetchMock = stubFetch(unauthorized(), 'hang');
    const { latest } = renderAuth();
    await waitStatus('anonymous');

    // Два вызова до повторного рендера (двойной клик): оба видят замыкание одного рендера.
    act(() => {
      latest.auth?.login();
      latest.auth?.login();
    });

    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(2));
    expect(statusOutput()).toHaveTextContent('authenticating');
  });
});

describe('автоматический вход — не более одного за запуск', () => {
  it('После свежего входа /api/me отвечает 401: новых запросов входа нет (всего один), anonymous с cause session-ended', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(TOKEN, 200), unauthorized());

    const { latest } = renderAuth();

    await waitStatus('anonymous');

    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
    expect(requestsTo(fetchMock, ME)).toHaveLength(1);
    expect(storedToken()).toBeNull();
    expect(latest.auth).toMatchObject({ status: 'anonymous', cause: 'session-ended', user: null });
  });

  it('После автоматического входа и успешного /api/me перепроверка с ответом 401 не запускает новый вход (всего один), токен удалён, anonymous с cause session-ended', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200), unauthorized());
    const { queryClient, latest } = renderAuth();
    await waitUser();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
    });

    await waitStatus('anonymous');
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
    expect(requestedUrls(fetchMock)).toEqual([LOGIN, ME, ME]);
    expect(storedToken()).toBeNull();
    expect(latest.auth).toMatchObject({ status: 'anonymous', cause: 'session-ended' });
  });

  it.each([
    ['ответом 500 без тела', () => emptyResponse(500)],
    ['сетевым сбоем', () => new TypeError('Failed to fetch')],
  ])(
    'После автоматического входа перепроверка завершается %s: authenticated, токен и пользователь сохранены',
    async (_name, outcome) => {
      inTelegram();
      const fetchMock = stubFetch(jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200), outcome());
      const { queryClient, latest } = renderAuth();
      await waitUser();

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      });
      await waitFor(() =>
        expect(screen.getByRole('status', { name: 'Ошибка' })).not.toHaveTextContent('нет'),
      );

      expect(statusOutput()).toHaveTextContent('authenticated');
      expect(latest.auth).toMatchObject({ status: 'authenticated', user: IVAN });
      expect(storedToken()).toBe('t1');
      expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
    },
  );
});

describe('выход в Telegram', () => {
  it('logout() удаляет токен и не отправляет запрос входа; login() отправляет', async () => {
    inTelegram();
    tokenStorage.set('t-old');
    const fetchMock = stubFetch(jsonResponse(IVAN, 200), 'hang');
    const { latest } = renderAuth();
    await waitUser();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Выйти' }));

    expect(storedToken()).toBeNull();
    expect(latest.auth).toMatchObject({ status: 'anonymous', cause: 'signed-out', user: null });
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(0);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Войти' }));

    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1));
    expect(statusOutput()).toHaveTextContent('authenticating');
  });

  it('После выхода двойной вызов login() в одном тике: один запрос входа, а не два', async () => {
    inTelegram();
    tokenStorage.set('t-old');
    const fetchMock = stubFetch(jsonResponse(IVAN, 200), 'hang');
    const { latest } = renderAuth();
    await waitUser();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Выйти' }));
    await waitStatus('anonymous');

    act(() => {
      latest.auth?.login();
      latest.auth?.login();
    });

    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1));
    expect(statusOutput()).toHaveTextContent('authenticating');
  });

  it('Выход во время запроса входа не блокирует следующий вход: после logout() запрос «Войти» отправляется', async () => {
    inTelegram();
    const fetchMock = stubFetch('hang', 'hang');
    const { latest } = renderAuth();
    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1));

    // `reset()` мутации входа отменяет только её состояние — запрос в сети продолжается.
    act(() => latest.auth?.logout());
    await waitStatus('anonymous');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Войти' }));

    // Предохранитель входа не «залип» на первом, прерванном вычислением состояния запросе.
    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(2));
    expect(statusOutput()).toHaveTextContent('authenticating');
  });
});
