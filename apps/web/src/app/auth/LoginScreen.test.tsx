import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';

import {
  LOGIN_PATH,
  ME_PATH,
  POLL_PATH,
  TOKEN_KEY,
  type Outcome,
  advanceTimers,
  authorizationOf,
  emptyResponse,
  goneResponse,
  jsonResponse,
  loginRequestResponse,
  meResponse,
  pendingResponse,
  requestsTo,
  requestedUrls,
  stubFetch,
  stubFetchRoutes,
  stubWindowOpen,
  stubWindowOpenBlocked,
  telegramUnavailableResponse,
  tokenResponse,
} from '../../test/auth';
import { englishAssistiveText } from '../../test/a11y';
import { accountsResponse } from '../../test/accounts';
import { renderApp } from '../../test/render';
import { App } from '../App';
import { SERVER_UNREACHABLE_MESSAGE, UNEXPECTED_RESPONSE_MESSAGE } from '../../shared/api/errors';
import { REQUEST_TIMEOUT_MS } from '../../shared/api/mutator';
import { tokenStorage } from '../../shared/auth/tokenStorage';

/*
 * Тексты заданы спецификацией (буквальные строки — независимая проверка констант `messages.ts`).
 * Опрос проверяется фальшивыми таймерами (`advanceTimers`), вкладка — заглушкой `window.open`.
 */
const HEADING = 'Вход';
const LOGIN_LABEL = 'Войти через Telegram';
const OPENING = 'Открываем Telegram…';
const WAITING = 'Нажмите «Начать» в Telegram. Вход завершится автоматически.';
const CANCEL = 'Отмена';
const OPEN_TELEGRAM = 'Открыть Telegram';
const LOGIN_FAILED = 'Не удалось войти';
const RETRY = 'Повторить';
const EXPIRED = 'Время ожидания истекло';
const EXPIRED_MESSAGE = 'Начните вход заново.';
const RESTART = 'Начать заново';
const SIGNING_IN = 'Выполняется вход…';
const TELEGRAM_UNAVAILABLE = 'Вход через Telegram недоступен. Попробуйте позже.';

const HEALTH_PATH = '/api/health';
const ACCOUNTS_PATH = '/api/accounts';

/** Ссылка бота из ответа создания — значения сценария «Нажатие кнопки». */
const DEEP_LINK = 'https://t.me/budgen_test_bot?start=t';

type FetchMock = ReturnType<typeof stubFetch>;

const healthyResponse = () => jsonResponse({ status: 'ok', database: 'ok' }, 200);

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

/** Настоящее приложение на заданном адресе (без сессии): показывается экран входа. */
const renderLoginApp = (path = '/') =>
  renderApp(
    <>
      <App />
      <LocationProbe />
    </>,
    { initialEntries: [path] },
  );

const loginButton = () => screen.getByRole('button', { name: LOGIN_LABEL });
const cancelButton = () => screen.getByRole('button', { name: CANCEL });
const retryButton = () => screen.getByRole('button', { name: RETRY });
const restartButton = () => screen.getByRole('button', { name: RESTART });
const address = () => screen.getByRole('status', { name: 'Текущий адрес' });
const storedToken = () => window.localStorage.getItem(TOKEN_KEY);
const loginRequests = (fetchMock: FetchMock) => requestsTo(fetchMock, LOGIN_PATH);
const pollRequests = (fetchMock: FetchMock) => requestsTo(fetchMock, POLL_PATH);

/** Нажать «Войти через Telegram» синхронно (работает и с фальшивыми таймерами). */
const clickLogin = () => fireEvent.click(loginButton());

/**
 * «Промотать» один тик: ответ заглушки, уведомление TanStack Query и запрос `/api/me` приходят
 * следующими тиками (таймер с нулевой задержкой, назначенный внутри промотки, срабатывает
 * на следующей миллисекунде — поэтому проматывается 1 мс, а не 0).
 */
const flush = () => advanceTimers(1);

/**
 * Нажать кнопку при фальшивых таймерах: фокус на ней, как при клике указателем, затем событие
 * `click` синхронно (user-event ждёт настоящих таймеров) и один тик до ответа API.
 */
const press = async (element: HTMLElement) => {
  element.focus();
  fireEvent.click(element);
  await flush();
};

/**
 * Заглушки по адресам для входа по ссылке: создание отвечает запросом с `expires_in` 300,
 * опрос — последовательностью `polls`, `/api/me` — «Иван Петров», главная — «API доступен».
 */
const stubLoginRoutes = (polls: Array<() => Outcome> = [pendingResponse]) =>
  stubFetchRoutes({
    [LOGIN_PATH]: [loginRequestResponse],
    [POLL_PATH]: polls,
    [ME_PATH]: [meResponse],
    [HEALTH_PATH]: [healthyResponse],
  });

/** Открыть вкладку и войти в ожидание: нажать кнопку и дождаться ответа создания. */
const startWaiting = async () => {
  clickLogin();
  await flush();
};

/** Экран входа: единственный заголовок уровня 1 — скрытый `h1` с данным текстом. */
const expectHeading = (text: string) => {
  const headings = screen.getAllByRole('heading');
  expect(headings).toHaveLength(1);
  expect(headings[0]).toBe(screen.getByRole('heading', { level: 1, name: text }));
  expect(headings[0]).toHaveClass('app-visually-hidden');
};

/** Экраны приложения не показаны: ни оболочки, ни навигации, ни раздела «Счета». */
const expectNoAppScreens = () => {
  expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  expect(screen.queryByRole('main')).not.toBeInTheDocument();
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Главная' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Счета' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 1, name: 'Главная' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Создать счёт' })).not.toBeInTheDocument();
};

/** Экран отказа: «Не удалось войти» (единственный `h1` и живая область `alert`), сообщение в точности и «Повторить». */
const expectFailure = (message: string) => {
  const alerts = screen.getAllByRole('alert');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toHaveTextContent(LOGIN_FAILED);
  // Сообщение — в точности заданное: без кода состояния, `detail` и технических строк.
  expect(within(alerts[0]!).getByText(message)).toBeInTheDocument();
  expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2);
  expectHeading(LOGIN_FAILED);
  const retry = within(alerts[0]!).getByRole('button', { name: RETRY });
  expect(retry).toBeEnabled();
  expect(screen.queryByRole('button', { name: LOGIN_LABEL })).not.toBeInTheDocument();
  expectNoAppScreens();
};

/** Все значения обоих хранилищ браузера — ключи и значения строками. */
const storageValues = (): string[] => {
  const entries = (storage: Storage): string[] => {
    const values: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null) values.push(key, storage.getItem(key) ?? '');
    }
    return values;
  };
  return [...entries(window.localStorage), ...entries(window.sessionStorage)];
};

/** Журнал консоли: методы, вызовы которых проверяются на отсутствие данных запроса. */
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Экран входа', () => {
  it('Открыт корень без входа: заголовок «Вход» и кнопка «Войти через Telegram»; заголовка «Главная» и нижней навигации нет; запросов к API нет', () => {
    const fetchMock = stubFetch();

    const { container } = renderLoginApp('/');

    expect(screen.getAllByText(HEADING)).toHaveLength(2);
    expectHeading(HEADING);
    expect(loginButton()).toBeEnabled();
    // Действия — кнопки antd стандартного размера: высота цели нажатия задаётся темой (controlHeight = 44).
    expect(loginButton()).toHaveClass('ant-btn');
    expect(loginButton()).not.toHaveClass('ant-btn-sm', 'ant-btn-lg');
    expect(screen.queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: RETRY })).not.toBeInTheDocument();
    expect(screen.queryByText(OPENING)).not.toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(englishAssistiveText(container)).toEqual([]);
    // Флаг разработки выключен (env не подменён): формы для разработки нет.
    expect(screen.queryByText('Вход для разработки')).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  });

  it('Открыт адрес раздела: на /accounts показан тот же экран входа, без падения и без признаков раздела «Счета»', () => {
    const fetchMock = stubFetch();

    renderLoginApp('/accounts');

    expect(screen.getAllByText(HEADING)).toHaveLength(2);
    expectHeading(HEADING);
    expect(loginButton()).toBeEnabled();
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/accounts');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('На /unknown показан тот же экран, текста «Страница не найдена» нет', () => {
    const fetchMock = stubFetch();

    renderLoginApp('/unknown');

    expectHeading(HEADING);
    expect(loginButton()).toBeEnabled();
    expectNoAppScreens();
    expect(screen.queryByText('Страница не найдена')).not.toBeInTheDocument();
    expect(address()).toHaveTextContent('/unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Вход по кнопке «Войти через Telegram»', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('Нажатие кнопки: один POST /api/auth/telegram без Authorization и без тела; вкладка открыта пустой по клику и переведена на deep_link; показаны текст ожидания и «Отмена»; до ответа создания запросов опроса не было', async () => {
    const { open, tab } = stubWindowOpen();
    const fetchMock = stubLoginRoutes();
    renderLoginApp('/accounts');

    // Синхронно по клику: пустая вкладка уже открыта, `opener` обнулён; ответа создания ещё нет.
    clickLogin();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenLastCalledWith('', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(tab.close).not.toHaveBeenCalled();
    expect(screen.getByText(OPENING)).toBeInTheDocument();
    expect(pollRequests(fetchMock)).toHaveLength(0);

    await flush();

    // Один запрос создания, без заголовка авторизации и без тела.
    expect(loginRequests(fetchMock)).toHaveLength(1);
    const [url, init] = loginRequests(fetchMock)[0] ?? [];
    expect(url).toBe(LOGIN_PATH);
    expect(init?.method).toBe('POST');
    expect(authorizationOf(init)).toBeNull();
    expect(init?.body).toBeUndefined();
    // Вкладка переведена на ссылку бота и не закрывалась.
    expect(tab.location.replace).toHaveBeenCalledTimes(1);
    expect(tab.location.replace).toHaveBeenCalledWith(DEEP_LINK);
    expect(tab.close).not.toHaveBeenCalled();
    // Экран ожидания; опрос до ответа создания не отправлялся.
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(cancelButton()).toBeEnabled();
    expect(screen.queryByText(OPENING)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: OPEN_TELEGRAM })).not.toBeInTheDocument();
    expect(pollRequests(fetchMock)).toHaveLength(0);
    expect(storedToken()).toBeNull();
    expectHeading(HEADING);
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/accounts');
  });

  it('Двойной клик: кнопка нажата дважды до получения ответа создания — один POST и вкладка открыта один раз; кнопка недоступна', async () => {
    const { open, tab } = stubWindowOpen();
    const fetchMock = stubFetchRoutes({ [LOGIN_PATH]: [() => 'hang'] });
    renderLoginApp('/');

    act(() => {
      loginButton().click();
      loginButton().click();
    });
    await flush();

    expect(open).toHaveBeenCalledTimes(1);
    expect(loginRequests(fetchMock)).toHaveLength(1);
    // Пока ответ не получен: кнопка недоступна, третий клик ничего не отправляет.
    expect(loginButton()).toBeDisabled();
    clickLogin();
    await flush();
    expect(loginRequests(fetchMock)).toHaveLength(1);
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(tab.close).not.toHaveBeenCalled();
  });

  it('Опрос в ожидании: через 2 секунды — один POST /api/auth/telegram/poll с телом {login_token, secret} и без Authorization; на 202 — тот же текст ожидания, ещё через 2 секунды — следующий запрос', async () => {
    stubWindowOpen();
    const fetchMock = stubLoginRoutes();
    // Моменты отправки запросов опроса — для проверки интервала.
    const pollTimes: number[] = [];
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => {
      if (String(url) === POLL_PATH) pollTimes.push(Date.now());
      return respond(url, init);
    });
    renderLoginApp('/');
    const clickedAt = Date.now();
    await startWaiting();

    expect(pollRequests(fetchMock)).toHaveLength(0);
    await advanceTimers(1_000);
    expect(pollRequests(fetchMock)).toHaveLength(0);

    // Ровно через 2 секунды после нажатия — первый запрос.
    await advanceTimers(1_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(pollTimes).toEqual([clickedAt + 2_000]);
    const [url, init] = pollRequests(fetchMock)[0] ?? [];
    expect(url).toBe(POLL_PATH);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(init?.body).toBe(JSON.stringify({ login_token: 't', secret: 's' }));
    expect(authorizationOf(init)).toBeNull();
    // Ответ 202: ожидание то же, уведомлений нет.
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();

    // Следующий запрос — через 2 секунды после ответа, не раньше.
    await advanceTimers(1_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    await advanceTimers(1_000);
    expect(pollRequests(fetchMock)).toHaveLength(2);
    expect(pollTimes).toEqual([clickedAt + 2_000, clickedAt + 4_000]);
    expect(screen.getByText(WAITING)).toBeInTheDocument();
  });

  it('Подтверждён: на запрос опроса приходит 200 с access_token «t1» и пользователем «Иван Петров» — опрос прекращён, токен под budgen.access_token, отправлен GET /api/me с заголовком; после его ответа показано приложение, экрана ожидания на странице нет', async () => {
    stubWindowOpen();
    let releaseMe!: (response: Response) => void;
    let polls = 0;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((url) => {
      switch (new URL(String(url), 'http://budgen.local').pathname) {
        case LOGIN_PATH:
          return Promise.resolve(loginRequestResponse());
        case POLL_PATH:
          polls += 1;
          return Promise.resolve(polls === 1 ? pendingResponse() : tokenResponse());
        case ME_PATH:
          // Ответ текущего пользователя висит, пока тест его не отпустит.
          return new Promise<Response>((resolve) => {
            releaseMe = resolve;
          });
        case HEALTH_PATH:
          return Promise.resolve(healthyResponse());
        default:
          return Promise.reject(new TypeError('Failed to fetch'));
      }
    });
    vi.stubGlobal('fetch', fetchMock);
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    await advanceTimers(2_000);

    // 200 с токеном: опрос прекращён, токен сохранён, запрошен текущий пользователь с заголовком.
    expect(pollRequests(fetchMock)).toHaveLength(2);
    expect(storedToken()).toBe('t1');
    expect(authorizationOf(requestsTo(fetchMock, ME_PATH)[0]?.[1])).toBe('Bearer t1');
    expect(requestedUrls(fetchMock)).toEqual([LOGIN_PATH, POLL_PATH, POLL_PATH, ME_PATH]);
    // Пока пользователь не получен — «Выполняется вход…», без оболочки и без экрана ожидания.
    expect(screen.getByText(SIGNING_IN)).toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
    expectNoAppScreens();

    // Экран входа размонтирован: по прошествии любых интервалов опрос не возобновляется.
    await advanceTimers(60_000);
    expect(pollRequests(fetchMock)).toHaveLength(2);
    expect(screen.getByText(SIGNING_IN)).toBeInTheDocument();

    await act(async () => {
      releaseMe(meResponse());
    });
    await flush();

    // После ответа — приложение; ни одного текста экранов входа на странице нет.
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(screen.getByRole('banner')).toHaveTextContent('Иван Петров');
    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(screen.queryByText(OPENING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: LOGIN_LABEL })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: HEADING })).not.toBeInTheDocument();
    expect(storedToken()).toBe('t1');
    expect(address()).toHaveTextContent('/');
  });
});

describe('Отмена и истёкшее ожидание', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('Отмена: в ожидании нажата «Отмена» — новых запросов опроса нет, показана кнопка «Войти через Telegram», токена в хранилище нет', async () => {
    stubWindowOpen();
    const fetchMock = stubLoginRoutes();
    renderLoginApp('/accounts');
    await startWaiting();
    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);

    await press(cancelButton());

    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
    expect(loginButton()).toBeEnabled();
    expect(storedToken()).toBeNull();
    await advanceTimers(60_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(0);
    expect(address()).toHaveTextContent('/accounts');
  });

  it('Отмена во время запроса опроса: поздний ответ с токеном не начинает сессию и опрос не продолжается', async () => {
    stubWindowOpen();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((url) => {
      const path = new URL(String(url), 'http://budgen.local').pathname;
      if (path === LOGIN_PATH) return Promise.resolve(loginRequestResponse());
      if (path === POLL_PATH) {
        // Запрос опроса висит, пока тест его не отпустит.
        return new Promise<Response>(() => {});
      }
      return Promise.reject(new TypeError('Failed to fetch'));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderLoginApp('/');
    await startWaiting();
    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);

    await press(cancelButton());
    expect(loginButton()).toBeEnabled();

    await advanceTimers(60_000);

    expect(storedToken()).toBeNull();
    expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(0);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(loginButton()).toBeEnabled();
  });

  it('Ответ 410: показаны «Время ожидания истекло» и «Начать заново»; опрос прекращён, новых запросов опроса нет; токен не сохранён', async () => {
    stubWindowOpen();
    const fetchMock = stubLoginRoutes([goneResponse]);
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(2_000);

    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(screen.getAllByText(EXPIRED)).toHaveLength(2);
    expect(screen.getByText(EXPIRED_MESSAGE)).toBeInTheDocument();
    expect(restartButton()).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent(EXPIRED);
    expectHeading(EXPIRED);
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
    expect(storedToken()).toBeNull();

    await advanceTimers(60_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(0);
    expectNoAppScreens();
  });

  it('Истёк срок ожидания: с создания прошло expires_in секунд, а подтверждение не получено — опрос прекращён, показаны «Время ожидания истекло» и «Начать заново»', async () => {
    stubWindowOpen();
    const fetchMock = stubFetchRoutes({
      [LOGIN_PATH]: [() => loginRequestResponse({ expires_in: 6 })],
      [POLL_PATH]: [pendingResponse],
    });
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(4_000);
    expect(pollRequests(fetchMock)).toHaveLength(2);
    expect(screen.getByText(WAITING)).toBeInTheDocument();

    // Шесть секунд с создания: третья итерация уже не отправляется.
    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(2);
    expect(screen.getAllByText(EXPIRED)).toHaveLength(2);
    expect(screen.getByText(EXPIRED_MESSAGE)).toBeInTheDocument();
    expect(restartButton()).toBeEnabled();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(storedToken()).toBeNull();

    await advanceTimers(60_000);
    expect(pollRequests(fetchMock)).toHaveLength(2);
  });

  it('Местный срок — ровно expires_in с создания: при сроке 300 секунд последний опрос уходит на 298-й секунде, на 300-й — истёкшее ожидание', async () => {
    stubWindowOpen();
    const fetchMock = stubLoginRoutes();
    renderLoginApp('/');
    await startWaiting();

    await advanceTimers(298_000);
    expect(pollRequests(fetchMock)).toHaveLength(149);
    expect(screen.getByText(WAITING)).toBeInTheDocument();

    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(149);
    expect(screen.getAllByText(EXPIRED)).toHaveLength(2);
  });

  it('Начать заново: нажата «Начать заново», затем «Войти через Telegram» — создание отвечает новым login_token, экран перешёл в ожидание, опрос идёт с новым login_token, а не со старым', async () => {
    const { open, tab } = stubWindowOpen();
    const secondLink = 'https://t.me/budgen_test_bot?start=t2';
    const fetchMock = stubFetchRoutes({
      [LOGIN_PATH]: [
        () => loginRequestResponse(),
        () => loginRequestResponse({ login_token: 't2', deep_link: secondLink }),
      ],
      [POLL_PATH]: [goneResponse, pendingResponse],
    });
    renderLoginApp('/');

    // Первая попытка: запрос истёк.
    await startWaiting();
    await advanceTimers(2_000);
    expect(screen.getAllByText(EXPIRED)).toHaveLength(2);

    // «Начать заново» возвращает исходный экран.
    await press(restartButton());
    expect(screen.queryByText(EXPIRED)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: RESTART })).not.toBeInTheDocument();
    expect(loginButton()).toBeEnabled();

    // Новая попытка: новая вкладка, новая ссылка, опрос — с новым токеном.
    await press(loginButton());
    expect(open).toHaveBeenCalledTimes(2);
    expect(loginRequests(fetchMock)).toHaveLength(2);
    expect(tab.location.replace).toHaveBeenLastCalledWith(secondLink);
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(screen.queryByText(EXPIRED)).not.toBeInTheDocument();

    await advanceTimers(2_000);
    const pollBodies = pollRequests(fetchMock).map(([, init]) => init?.body);
    expect(pollBodies).toEqual([
      JSON.stringify({ login_token: 't', secret: 's' }),
      JSON.stringify({ login_token: 't2', secret: 's' }),
    ]);
  });
});

describe('Ссылка не открылась автоматически', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('Вкладка заблокирована: браузер отказался открыть новую вкладку — на экране ожидания ссылка «Открыть Telegram» с адресом deep_link и target="_blank"; запросы опроса отправляются', async () => {
    const open = stubWindowOpenBlocked();
    const fetchMock = stubLoginRoutes();
    renderLoginApp('/');

    await startWaiting();

    const link = screen.getByRole('link', { name: OPEN_TELEGRAM });
    expect(link).toHaveAttribute('href', DEEP_LINK);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // Ссылка — кнопка antd стандартного размера: цель нажатия не ниже 44 px.
    expect(link).toHaveClass('ant-btn');
    // Ожидание продолжается: экран на месте, опрос идёт.
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(cancelButton()).toBeEnabled();
    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(address()).toHaveTextContent('/');
  });

  it('Вкладка открыта: ссылки «Открыть Telegram» на экране нет', async () => {
    stubWindowOpen();
    stubLoginRoutes();
    renderLoginApp('/');

    await startWaiting();

    expect(screen.queryByRole('link', { name: OPEN_TELEGRAM })).not.toBeInTheDocument();
  });
});

describe('Отказ создания запроса на вход показывается пользователю', () => {
  it('Вход недоступен: 503 — «Не удалось войти», «Вход через Telegram недоступен. Попробуйте позже.» и «Повторить»; токен в хранилище отсутствует; запросов опроса не было; пустая вкладка закрыта', async () => {
    const { tab } = stubWindowOpen();
    const fetchMock = stubFetch(telegramUnavailableResponse());
    const { container } = renderLoginApp('/');

    await userEvent.setup().click(loginButton());
    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));

    expectFailure(TELEGRAM_UNAVAILABLE);
    // Тело ответа (ключ `detail`, код 503) на экран не передаётся.
    expect(container.textContent).not.toMatch(/"detail"|\b503\b/);
    expect(storedToken()).toBeNull();
    expect(pollRequests(fetchMock)).toHaveLength(0);
    expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(0);
    // Ссылки не будет: пустая вкладка закрыта.
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it.each([
    ['пустое тело', () => emptyResponse(200)],
    ['нет secret и deep_link', () => jsonResponse({ login_token: 't', expires_in: 300 }, 200)],
    ['отрицательный срок', () => loginRequestResponse({ expires_in: -1 })],
    ['ссылка не https', () => loginRequestResponse({ deep_link: 'javascript:alert(1)' })],
  ])(
    'Ответ не по контракту: %s — «Не удалось войти», «Не удалось прочитать ответ сервера. Попробуйте позже.» и «Повторить»; приложение не упало',
    async (_name, outcome) => {
      const { tab } = stubWindowOpen();
      const fetchMock = stubFetch(outcome());
      const { container } = renderLoginApp('/');

      await userEvent.setup().click(loginButton());
      await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));

      expectFailure(UNEXPECTED_RESPONSE_MESSAGE);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(tab.close).toHaveBeenCalledTimes(1);
      expect(tab.location.replace).not.toHaveBeenCalled();
      expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
      expect(container.textContent).not.toContain('javascript:');
      expect(storedToken()).toBeNull();
    },
  );

  it('Прочий 4xx: 422 — «Не удалось прочитать ответ сервера. Попробуйте позже.» и «Повторить»; код состояния и текст detail на экране нет', async () => {
    stubWindowOpen();
    stubFetch(
      jsonResponse(
        { detail: [{ loc: ['body', 'x'], msg: 'Field required', type: 'missing' }] },
        422,
      ),
    );
    const { container } = renderLoginApp('/');

    await userEvent.setup().click(loginButton());
    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));

    expectFailure(UNEXPECTED_RESPONSE_MESSAGE);
    expect(container.textContent).not.toMatch(/422|Field required|"detail"/);
  });

  it('Повтор: нажата «Повторить», запрос создания отвечает 200 с deep_link — ссылка открыта в новой вкладке, показано ожидание', async () => {
    const { open, tab } = stubWindowOpen();
    const fetchMock = stubFetch(telegramUnavailableResponse(), loginRequestResponse());
    renderLoginApp('/');
    const user = userEvent.setup();
    await user.click(loginButton());
    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));

    await user.click(retryButton());

    expect(await screen.findByText(WAITING)).toBeInTheDocument();
    expect(screen.queryByText(LOGIN_FAILED)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(requestedUrls(fetchMock)).toEqual([LOGIN_PATH, LOGIN_PATH]);
    expect(open).toHaveBeenCalledTimes(2);
    expect(tab.location.replace).toHaveBeenCalledTimes(1);
    expect(tab.location.replace).toHaveBeenCalledWith(DEEP_LINK);
    expect(cancelButton()).toBeEnabled();
  });

  it('Двойной клик по «Повторить»: один повторный запрос создания и одна новая вкладка', async () => {
    const { open } = stubWindowOpen();
    const fetchMock = stubFetch(telegramUnavailableResponse(), 'hang');
    renderLoginApp('/');
    const user = userEvent.setup();
    await user.click(loginButton());
    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));

    await user.dblClick(retryButton());

    await waitFor(() => expect(loginRequests(fetchMock)).toHaveLength(2));
    expect(open).toHaveBeenCalledTimes(2);
    expect(screen.getByText(OPENING)).toBeInTheDocument();
  });
});

describe('Сбой связи во время ожидания', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('Ответ 502 с пустым телом: показаны текст ожидания и общее сообщение; через 2 секунды отправлен новый запрос опроса; технических строк и фрагментов HTML на экране нет', async () => {
    stubWindowOpen();
    const fetchMock = stubLoginRoutes([() => emptyResponse(502), pendingResponse]);
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(2_000);

    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    // Сбой связи — вежливая живая область: действие от пользователя не требуется.
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: RETRY })).not.toBeInTheDocument();
    expect(screen.queryByText(LOGIN_FAILED)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/502|Bad Gateway|<html/i);
    expect(storedToken()).toBeNull();
    expectNoAppScreens();

    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(2);
    // Ответ 202: связь восстановилась — общее сообщение ушло, ожидание то же.
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByText(WAITING)).toBeInTheDocument();
  });

  it('Нет соединения: запрос опроса отклонён браузером — то же общее сообщение, опрос продолжается; строки «Failed to fetch» на экране нет', async () => {
    stubWindowOpen();
    const fetchMock = stubLoginRoutes([
      () => new TypeError('Failed to fetch'),
      () => new TypeError('Failed to fetch'),
      pendingResponse,
    ]);
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(4_000);

    expect(pollRequests(fetchMock)).toHaveLength(2);
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Failed to fetch');
    expect(storedToken()).toBeNull();

    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(3);
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();
  });

  it('Таймаут: запрос опроса не получает ответа 25 секунд — общее сообщение, опрос продолжается', async () => {
    stubWindowOpen();
    const fetchMock = stubLoginRoutes([() => 'hang', pendingResponse]);
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(2_000 + REQUEST_TIMEOUT_MS - 2);
    expect(pollRequests(fetchMock)).toHaveLength(1);
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();

    // 25 секунд с отправки запроса.
    await advanceTimers(2);
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Timeout|Abort|Время ожидания ответа/);

    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(2);
  });

  it('Связь вернулась: после нескольких неудачных запросов опрос отвечает 200 — токен сохранён и показано приложение', async () => {
    stubWindowOpen();
    const fetchMock = stubFetchRoutes({
      [LOGIN_PATH]: [loginRequestResponse],
      [POLL_PATH]: [
        () => new TypeError('Failed to fetch'),
        () => emptyResponse(502),
        tokenResponse,
      ],
      [ME_PATH]: [meResponse],
      [ACCOUNTS_PATH]: [() => accountsResponse([])],
    });
    renderLoginApp('/accounts');

    await startWaiting();
    await advanceTimers(6_000);
    await flush();

    expect(pollRequests(fetchMock)).toHaveLength(3);
    expect(storedToken()).toBe('t1');
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(address()).toHaveTextContent('/accounts');
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
  });

  it('Постоянный сбой связи не оставляет ожидание навсегда: по местному сроку — истёкшее ожидание', async () => {
    stubWindowOpen();
    const fetchMock = stubFetchRoutes({
      [LOGIN_PATH]: [() => loginRequestResponse({ expires_in: 7 })],
      [POLL_PATH]: [() => new TypeError('Failed to fetch')],
    });
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(6_000);
    expect(pollRequests(fetchMock)).toHaveLength(3);
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(WAITING)).toBeInTheDocument();

    // Следующая итерация назначена на 8-ю секунду — местный срок (7 секунд) уже истёк.
    await advanceTimers(2_000);
    expect(pollRequests(fetchMock)).toHaveLength(3);
    expect(screen.getAllByText(EXPIRED)).toHaveLength(2);
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();
  });
});

describe('Данные запроса на вход не разглашаются клиентом', () => {
  const LOGIN_TOKEN = 'login-token-Zq7SUdJyLmKc0wXxVb';
  const SECRET = 'secret-Pv3nRtYhB6aGf8dWsE1M';

  /** Значения `login_token` и `secret` нигде, кроме тела запроса опроса: не в хранилищах, не в журнале консоли, не в разметке. */
  const expectRequestDataPrivate = (consoleSpies: Array<{ mock: { calls: unknown[][] } }>) => {
    for (const value of [LOGIN_TOKEN, SECRET]) {
      for (const stored of storageValues()) expect(stored).not.toContain(value);
      for (const spy of consoleSpies) {
        for (const call of spy.mock.calls) {
          for (const argument of call) expect(JSON.stringify(argument)).not.toContain(value);
        }
      }
      expect(document.documentElement.outerHTML).not.toContain(value);
    }
  };

  const stubPrivateLogin = (polls: Array<() => Outcome>) =>
    stubFetchRoutes({
      [LOGIN_PATH]: [() => loginRequestResponse({ login_token: LOGIN_TOKEN, secret: SECRET })],
      [POLL_PATH]: polls,
      [ME_PATH]: [meResponse],
      [HEALTH_PATH]: [healthyResponse],
    });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('После входа: в localStorage и sessionStorage нет значений login_token и secret; ни одного вызова журнала консоли с ними не было', async () => {
    const consoleSpies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method));
    stubWindowOpen();
    const fetchMock = stubPrivateLogin([pendingResponse, tokenResponse]);
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(4_000);
    await flush();

    // Вход завершён успехом: единственная запись хранилищ — токен доступа.
    expect(storedToken()).toBe('t1');
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(window.localStorage.length).toBe(1);
    expect(window.sessionStorage.length).toBe(0);
    expect(pollRequests(fetchMock)[1]?.[1]?.body).toBe(
      JSON.stringify({ login_token: LOGIN_TOKEN, secret: SECRET }),
    );
    expectRequestDataPrivate(consoleSpies);
  });

  it('После отмены: в хранилищах браузера нет значений login_token и secret', async () => {
    const consoleSpies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method));
    stubWindowOpen();
    stubPrivateLogin([pendingResponse]);
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(2_000);
    await press(cancelButton());

    expect(loginButton()).toBeEnabled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expectRequestDataPrivate(consoleSpies);
  });
});

describe('Состояние входа', () => {
  it('Ответ на вход ещё не получен: кнопка «Войти через Telegram» недоступна и показан «Открываем Telegram…»; навигации «Главная» и «Счета» и кнопки «Повторить» на экране нет', async () => {
    stubWindowOpen();
    stubFetch('hang');
    const { container } = renderLoginApp('/accounts');

    await userEvent.setup().click(loginButton());

    expect(await screen.findByText(OPENING)).toBeInTheDocument();
    expect(screen.getByText(OPENING).closest('[role="status"]')).not.toBeNull();
    expect(loginButton()).toBeDisabled();
    expect(screen.queryByRole('button', { name: RETRY })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/accounts');
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('Токен получен, пользователь ещё не загружен: показан «Выполняется вход…», оболочки приложения на экране нет', async () => {
    vi.useFakeTimers();
    stubWindowOpen();
    stubFetchRoutes({
      [LOGIN_PATH]: [loginRequestResponse],
      [POLL_PATH]: [tokenResponse],
      [ME_PATH]: [() => 'hang'],
    });
    renderLoginApp('/');

    await startWaiting();
    await advanceTimers(2_000);
    await flush();

    expect(storedToken()).toBe('t1');
    expect(screen.getByText(SIGNING_IN)).toBeInTheDocument();
    expect(screen.getByText(SIGNING_IN).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: LOGIN_LABEL })).not.toBeInTheDocument();
    expectHeading(HEADING);
    expectNoAppScreens();
  });

  it('Ожидание подтверждения: показаны текст ожидания и кнопка «Отмена», а текста «Выполняется вход…» на экране нет', async () => {
    vi.useFakeTimers();
    stubWindowOpen();
    stubLoginRoutes();
    renderLoginApp('/');

    await startWaiting();

    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(cancelButton()).toBeEnabled();
    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expect(screen.queryByText(OPENING)).not.toBeInTheDocument();
  });
});

describe('Сбой связи при входе', () => {
  it.each([
    ['API не запущен: 502 с пустым телом', () => emptyResponse(502), /\b502\b|Bad Gateway/],
    [
      'Нет соединения: запрос отклонён браузером',
      () => new TypeError('Failed to fetch'),
      /Failed to fetch/,
    ],
  ])(
    '%s — «Не удалось войти», общее сообщение и «Повторить»; технических строк и фрагментов HTML на экране нет',
    async (_name, outcome, technical) => {
      const { tab } = stubWindowOpen();
      stubFetch(outcome());
      const { container } = renderLoginApp('/');
      const user = userEvent.setup();

      await user.click(loginButton());
      await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));

      expectFailure(SERVER_UNREACHABLE_MESSAGE);
      expect(container.textContent).not.toMatch(technical);
      expect(storedToken()).toBeNull();
      expect(tab.close).toHaveBeenCalledTimes(1);
    },
  );

  it('API не отвечает: запрос создания не получает ответа 25 секунд — «Не удалось войти», общее сообщение и «Повторить» вместо экрана ожидания; технических строк на экране нет', async () => {
    vi.useFakeTimers();
    const { tab } = stubWindowOpen();
    const fetchMock = stubFetch('hang');
    renderLoginApp('/');

    await startWaiting();
    expect(loginRequests(fetchMock)).toHaveLength(1);
    expect(screen.getByText(OPENING)).toBeInTheDocument();

    // За миллисекунду до предельного времени ответа нет — экран «Открываем Telegram…» на месте.
    await advanceTimers(REQUEST_TIMEOUT_MS - 2);
    expect(screen.getByText(OPENING)).toBeInTheDocument();

    // 25 секунд: предельное время истекло.
    await advanceTimers(2);
    // Результат мутации приходит следующим тиком диспетчера запросов.
    await flush();

    expectFailure(SERVER_UNREACHABLE_MESSAGE);
    expect(document.body.textContent).not.toMatch(/Timeout|Abort/);
    expect(screen.queryByText(OPENING)).not.toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(storedToken()).toBeNull();
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(loginRequests(fetchMock)).toHaveLength(1);
    expect(pollRequests(fetchMock)).toHaveLength(0);
  });

  it('Повтор успешен: на экране отказа нажата «Повторить», запрос создания отвечает 200 — ссылка открыта в новой вкладке и показано ожидание', async () => {
    vi.useFakeTimers();
    const { open, tab } = stubWindowOpen();
    stubFetchRoutes({
      [LOGIN_PATH]: [() => emptyResponse(502), loginRequestResponse],
      [POLL_PATH]: [pendingResponse],
    });
    renderLoginApp('/');

    clickLogin();
    await flush();
    expectFailure(SERVER_UNREACHABLE_MESSAGE);

    await press(retryButton());

    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(open).toHaveBeenCalledTimes(2);
    expect(tab.location.replace).toHaveBeenCalledWith(DEEP_LINK);
  });
});

describe('недоступное хранилище', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('localStorage недоступен для записи: вход по ссылке завершается показом приложения, падения нет', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    try {
      stubWindowOpen();
      const fetchMock = stubFetchRoutes({
        [LOGIN_PATH]: [loginRequestResponse],
        [POLL_PATH]: [tokenResponse],
        [ME_PATH]: [meResponse],
        [HEALTH_PATH]: [healthyResponse],
      });
      renderLoginApp('/');

      await startWaiting();
      await advanceTimers(2_000);
      await flush();

      expect(storedToken()).toBeNull();
      // Токен действует из памяти до перезагрузки страницы.
      expect(tokenStorage.get()).toBe('t1');
      expect(authorizationOf(requestsTo(fetchMock, ME_PATH)[0]?.[1])).toBe('Bearer t1');
      expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
      expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
      expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    } finally {
      setItem.mockRestore();
      tokenStorage.clear();
    }
  });
});

describe('доступность экрана входа', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('Каждое состояние — ровно один h1 и русский текст для вспомогательных технологий', async () => {
    stubWindowOpenBlocked();
    // Первый запрос создания висит, пока тест не отпустит ответ (503); второй отвечает запросом.
    let releaseFirst!: (response: Response) => void;
    let creations = 0;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((url) => {
      switch (new URL(String(url), 'http://budgen.local').pathname) {
        case LOGIN_PATH:
          creations += 1;
          return creations === 1
            ? new Promise<Response>((resolve) => {
                releaseFirst = resolve;
              })
            : Promise.resolve(loginRequestResponse());
        case POLL_PATH:
          return Promise.resolve(
            pollRequests(fetchMock).length === 1 ? emptyResponse(502) : goneResponse(),
          );
        default:
          return Promise.reject(new TypeError('Failed to fetch'));
      }
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderLoginApp('/');

    // Исходный экран.
    expectHeading(HEADING);
    expect(englishAssistiveText(container)).toEqual([]);

    // Запрос создания в полёте: «Открываем Telegram…» — живая область status.
    await press(loginButton());
    expect(screen.getByText(OPENING)).toBeInTheDocument();
    expect(screen.getByText(OPENING).closest('[role="status"]')).not.toBeNull();
    expectHeading(HEADING);
    expect(englishAssistiveText(container)).toEqual([]);

    // Отказ — живая область alert.
    await act(async () => {
      releaseFirst(telegramUnavailableResponse());
    });
    await flush();
    expectFailure(TELEGRAM_UNAVAILABLE);
    expect(englishAssistiveText(container)).toEqual([]);

    // Ожидание со ссылкой «Открыть Telegram»; сбой опроса — общее сообщение живой областью status.
    await press(retryButton());
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(screen.getByText(WAITING).closest('[role="status"]')).not.toBeNull();
    expect(screen.getByRole('link', { name: OPEN_TELEGRAM })).toBeInTheDocument();
    expect(englishAssistiveText(container)).toEqual([]);
    await advanceTimers(2_000);
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE).closest('[role="status"]')).not.toBeNull();
    expect(englishAssistiveText(container)).toEqual([]);

    // Истёкшее ожидание — живая область alert.
    await advanceTimers(2_000);
    expect(screen.getAllByText(EXPIRED)).toHaveLength(2);
    expectHeading(EXPIRED);
    expect(screen.getByRole('alert')).toHaveTextContent(EXPIRED);
    expect(screen.getByRole('alert')).toHaveTextContent(EXPIRED_MESSAGE);
    expect(englishAssistiveText(container)).toEqual([]);
    expect(loginRequests(fetchMock)).toHaveLength(2);
  });

  it('«Войти через Telegram» переносит фокус на заголовок (кнопка блокируется); Tab ведёт на «Отмена»; после «Отмена» — снова заголовок, затем Tab ведёт на «Войти через Telegram»', async () => {
    // Настоящие указатель и клавиатура user-event ждут настоящих таймеров.
    vi.useRealTimers();
    stubWindowOpen();
    stubLoginRoutes();
    const { container } = renderLoginApp('/');
    const user = userEvent.setup();
    await user.click(loginButton());
    expect(await screen.findByText(WAITING)).toBeInTheDocument();

    // Кнопка входа заблокирована и исчезла из ожидания: фокус — на заголовке экрана.
    const heading = screen.getByRole('heading', { level: 1, name: HEADING });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute('tabindex', '-1');
    // Заголовок не входит в порядок Tab: следующая остановка — действие экрана.
    await user.tab();
    expect(cancelButton()).toHaveFocus();

    await user.click(cancelButton());

    // Кнопка «Отмена» исчезла вместе с ожиданием: фокус — снова на заголовке.
    expect(screen.getByRole('heading', { level: 1, name: HEADING })).toHaveFocus();
    expect(screen.getByRole('heading', { level: 1, name: HEADING })).toHaveAttribute(
      'tabindex',
      '-1',
    );
    await user.tab();
    expect(loginButton()).toHaveFocus();
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('«Начать заново» возвращает фокус на заголовок экрана', async () => {
    stubWindowOpen();
    stubLoginRoutes([goneResponse]);
    renderLoginApp('/');
    await startWaiting();
    await advanceTimers(2_000);

    await press(restartButton());

    expect(screen.getByRole('heading', { level: 1, name: HEADING })).toHaveFocus();
    expect(loginButton()).toBeEnabled();
  });
});
