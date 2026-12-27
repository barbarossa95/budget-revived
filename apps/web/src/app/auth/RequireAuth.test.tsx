import { QueryClient, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';

import { App } from '../App';
import { queryClientConfig } from '../queryClient';
import { getGetMeQueryKey } from '../../shared/api/generated';
import type { HealthResponse } from '../../shared/api/generated/model';
import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { tokenStorage } from '../../shared/auth/tokenStorage';
import { CASH, accountsResponse } from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import { cssRule, readFile } from '../../test/css';
import {
  LOGIN_PATH,
  ME_PATH,
  POLL_PATH,
  TOKEN_KEY,
  advanceTimers,
  authorizationOf,
  emptyResponse,
  jsonResponse,
  loginRequestResponse,
  meResponse,
  requestsTo,
  requestedUrls,
  stubFetch,
  stubFetchRoutes,
  stubWindowOpen,
  tokenResponse,
  unauthorized,
  waitForSessionEndedScreen,
} from '../../test/auth';
import { renderApp } from '../../test/render';

// Обычный браузер без флага разработки: подмены `env` нет (форма для разработки не существует),
// вход — по кнопке «Войти через Telegram».

const HEALTH: HealthResponse = { status: 'ok', database: 'ok' };

const ACCOUNTS = '/api/accounts';

const SIGNING_IN = 'Выполняется вход…';
const LOGIN_FAILED = 'Не удалось войти';
const LOGIN_LABEL = 'Войти через Telegram';

/** Тексты экранов входа — их не должно быть на экране вошедшего. */
const LOGIN_SCREEN_TEXTS = [
  SIGNING_IN,
  LOGIN_FAILED,
  LOGIN_LABEL,
  'Открываем Telegram…',
  'Нажмите «Начать» в Telegram. Вход завершится автоматически.',
  'Отмена',
  'Время ожидания истекло',
  'Начать заново',
  'Вход для разработки',
  'Сессия завершилась. Войдите заново.',
];

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

const address = () => screen.getByRole('status', { name: 'Текущий адрес' });

interface RenderProtectedOptions {
  signedIn?: true;
  /**
   * По умолчанию — тестовый клиент без повторов. Настоящий клиент с умолчаниями приложения
   * (`new QueryClient(queryClientConfig)`) передают проверки самой конфигурации.
   */
  queryClient?: QueryClient;
}

const renderProtected = (initialEntries: string[], options: RenderProtectedOptions = {}) =>
  renderApp(
    <>
      <App />
      <LocationProbe />
    </>,
    { initialEntries, ...options },
  );

/** Экран входа: ровно один заголовок уровня 1 «Вход» и кнопка «Войти через Telegram»; вспомогательный текст — русский. */
const expectLoginScreen = () => {
  const headings = screen.getAllByRole('heading');
  expect(headings).toHaveLength(1);
  expect(headings[0]).toBe(screen.getByRole('heading', { level: 1, name: 'Вход' }));
  expect(screen.getByRole('button', { name: LOGIN_LABEL })).toBeEnabled();
  expect(englishAssistiveText(document.body)).toEqual([]);
};

/** Оболочки и экранов приложения на экране нет — ни разделов, ни навигации, ни страницы 404. */
const expectNoAppScreens = () => {
  expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Главная' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Счета' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 1, name: 'Главная' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
  // Признаки раздела «Счета»: кнопка создания, состояния списка и имена счетов.
  expect(screen.queryByRole('button', { name: 'Создать счёт' })).not.toBeInTheDocument();
  expect(screen.queryByText('Загружаем счета…')).not.toBeInTheDocument();
  expect(screen.queryByText('Счетов пока нет.')).not.toBeInTheDocument();
  expect(screen.queryByText(CASH.name)).not.toBeInTheDocument();
  expect(screen.queryByText('Страница не найдена')).not.toBeInTheDocument();
};

const expectNoLoginScreens = () => {
  for (const text of LOGIN_SCREEN_TEXTS) {
    expect(screen.queryByText(text)).not.toBeInTheDocument();
  }
  expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 1, name: 'Вход' })).not.toBeInTheDocument();
  expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
};

/** Выполнить обещание внутри act — с обновлением состояния запросов и экрана. */
const actAsync = (action: () => Promise<unknown>) =>
  act(async () => {
    await action();
  });

/** Ширина окна тестового окружения: тест узкого экрана меняет её — после теста возвращается. */
const INITIAL_INNER_WIDTH = window.innerWidth;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.innerWidth = INITIAL_INNER_WIDTH;
  // Тесты «нет сети» снимают признак онлайна — возвращаем, чтобы он не перетёк в другие тесты.
  onlineManager.setOnline(true);
});

describe('Экран входа', () => {
  it('Открыт корень без входа: показаны заголовок «Вход» и кнопка «Войти через Telegram»; заголовка «Главная» и нижней навигации нет; запросов к API нет', () => {
    const fetchMock = stubFetch();

    renderProtected(['/']);

    expectLoginScreen();
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Открыт адрес раздела: на /accounts показан тот же экран входа, без падения и без признаков раздела «Счета»; запросов нет', () => {
    const fetchMock = stubFetch();

    renderProtected(['/accounts']);

    expectLoginScreen();
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/accounts');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Открыт неизвестный адрес без входа: на /unknown тот же экран, текста «Страница не найдена» нет', () => {
    const fetchMock = stubFetch();

    renderProtected(['/unknown']);

    expectLoginScreen();
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Флаг разработки выключен: на экране входа формы для разработки нет', () => {
    stubFetch();

    renderProtected(['/']);

    expect(screen.getByRole('button', { name: LOGIN_LABEL })).toBeEnabled();
    expect(screen.queryByText('Вход для разработки')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('spinbutton', { name: 'Идентификатор Telegram' }),
    ).not.toBeInTheDocument();
  });

  it('Узкий экран до входа: без сессии при 360 px открыт / — экран входа отрендерен, в стилях (включая экраны входа) нет фиксированных ширин больше 320 px', () => {
    stubFetch();
    window.innerWidth = 360;

    renderProtected(['/']);

    expectLoginScreen();
    expect(address()).toHaveTextContent('/');

    // "горизонтальной прокрутки нет" — автоматической проверки нет, свойство подтверждается чтением CSS.
    // Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
    const stylesUrl = '../styles.css';
    const css = readFile(new URL(stylesUrl, import.meta.url));
    const fixedWidths = [...css.matchAll(/(?:^|[^-])width:\s*(\d+(?:\.\d+)?)px/g)].map((match) =>
      Number(match[1]),
    );
    expect(fixedWidths.length).toBeGreaterThan(0);
    expect(fixedWidths.every((width) => width <= 320)).toBe(true);
    expect(css).not.toMatch(/width:\s*(?:1\d\d|\d{3,})(?:\.\d+)?vw/);
    // Стили экранов входа входят в проверяемый файл.
    expect(cssRule(css, '.app-auth-screen')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(cssRule(css, '.app-auth-splash')).toMatch(/display:\s*flex/);
  });
});

describe('Глубокие ссылки сохраняются после входа', () => {
  it('Вход по глубокой ссылке: на /accounts вход по ссылке бота, /api/me — 200 → заголовок «Счета», адрес /accounts; запросы — только вход, пользователь и список счетов', async () => {
    vi.useFakeTimers();
    stubWindowOpen();
    const fetchMock = stubFetchRoutes({
      [LOGIN_PATH]: [loginRequestResponse],
      [POLL_PATH]: [tokenResponse],
      [ME_PATH]: [meResponse],
      [ACCOUNTS]: [() => accountsResponse([])],
    });
    renderProtected(['/accounts']);

    expectLoginScreen();
    fireEvent.click(screen.getByRole('button', { name: LOGIN_LABEL }));
    // Ответ создания → первый опрос (200 с токеном) → ответ текущего пользователя.
    await advanceTimers(1);
    await advanceTimers(2_000);
    await advanceTimers(1);

    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(address()).toHaveTextContent('/accounts');
    expect(requestedUrls(fetchMock)).toEqual([LOGIN_PATH, POLL_PATH, ME_PATH, ACCOUNTS]);
    expect(authorizationOf(requestsTo(fetchMock, ME_PATH)[0]?.[1])).toBe('Bearer t1');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('t1');
    expectNoLoginScreens();
  });

  it('Неизвестный адрес: на /unknown после входа — «Страница не найдена» на /unknown', async () => {
    vi.useFakeTimers();
    stubWindowOpen();
    const fetchMock = stubFetchRoutes({
      [LOGIN_PATH]: [loginRequestResponse],
      [POLL_PATH]: [tokenResponse],
      [ME_PATH]: [meResponse],
    });
    renderProtected(['/unknown']);

    fireEvent.click(screen.getByRole('button', { name: LOGIN_LABEL }));
    await advanceTimers(1);
    await advanceTimers(2_000);
    await advanceTimers(1);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Страница не найдена' }),
    ).toBeInTheDocument();
    expect(address()).toHaveTextContent('/unknown');
    expect(requestedUrls(fetchMock)).toEqual([LOGIN_PATH, POLL_PATH, ME_PATH]);
    expectNoLoginScreens();
  });
});

describe('Экран входа не показывается вошедшим', () => {
  it.each([
    ['/', ['/api/health']],
    ['/accounts', [ACCOUNTS]],
    ['/unknown', []],
  ])(
    'Сессия сохранена: на %s запросов входа нет и нет ни одного текста экранов входа',
    async (path, expectedUrls) => {
      const fetchMock = stubFetch(
        path === '/accounts' ? accountsResponse([CASH]) : jsonResponse(HEALTH, 200),
      );

      renderProtected([path], { signedIn: true });

      // Синхронно: сессия создана без сети, экраны приложения открыты сразу.
      expectNoLoginScreens();
      // И после ответа страницы — тоже. Единственные запросы — запросы самой страницы
      // (главная — состояние API, раздел «Счета» — список счетов), не входа.
      await waitFor(() => expect(requestedUrls(fetchMock)).toEqual(expectedUrls));
      if (path === '/') {
        await waitFor(() =>
          expect(screen.queryByText('Проверяем связь с сервером…')).not.toBeInTheDocument(),
        );
      }
      if (path === '/accounts') {
        expect(await screen.findByText(CASH.name)).toBeInTheDocument();
      }
      expectNoLoginScreens();
      expect(requestsTo(fetchMock, LOGIN_PATH)).toHaveLength(0);
      expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(0);
    },
  );

  it('Открыт раздел с сохранённой сессией: /accounts с токеном в хранилище, /api/me отвечает 200 → показан раздел «Счета», ни одного экрана входа нет', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(meResponse(), accountsResponse([CASH]));

    renderProtected(['/accounts']);

    expect(await screen.findByText(CASH.name)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(authorizationOf(requestsTo(fetchMock, ME_PATH)[0]?.[1])).toBe('Bearer t1');
    expect(requestsTo(fetchMock, LOGIN_PATH)).toHaveLength(0);
    expectNoLoginScreens();
  });
});

describe('Недействительный токен удаляется', () => {
  it('Токен отклонён: /api/me отвечает 401 — отправлен ровно один /api/me, ключ хранилища удалён, экраны приложения не показаны, показан экран входа с сообщением; запросов к /api/auth/telegram не было', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(unauthorized());

    renderProtected(['/accounts']);

    await waitForSessionEndedScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(ME_PATH);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(address()).toHaveTextContent('/accounts');
    expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, LOGIN_PATH)).toHaveLength(0);
  });
});

describe('Сбой проверки сессии', () => {
  it('Сохранённый токен и /api/me 500 без тела: «Не удалось войти» с общим сообщением; «Повторить» отправляет второй /api/me, после ответа 200 показано приложение', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(emptyResponse(500), meResponse(), jsonResponse(HEALTH, 200));

    renderProtected(['/']);

    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeEnabled();
    const headings = screen.getAllByRole('heading');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toBe(screen.getByRole('heading', { level: 1, name: LOGIN_FAILED }));
    expect(screen.queryByRole('button', { name: LOGIN_LABEL })).not.toBeInTheDocument();
    expectNoAppScreens();
    expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(1);
    expect(tokenStorage.get()).toBe('t1');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Повторить' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(2);
    expectNoLoginScreens();
  });

  it.each([
    ['500 без тела', () => emptyResponse(500)],
    ['сетевым сбоем', () => new TypeError('Failed to fetch')],
  ])(
    'Сессия подтверждена, фоновая перепроверка /api/me завершается %s: экраны приложения остаются',
    async (_name, outcome) => {
      // Первый запрос на /accounts — список счетов (страница раздела), второй — перепроверка /api/me.
      const fetchMock = stubFetch(accountsResponse([CASH]), outcome());
      const { queryClient } = renderProtected(['/accounts'], { signedIn: true });
      expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();

      await actAsync(() => queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() }));
      await waitFor(() =>
        expect(queryClient.getQueryState(getGetMeQueryKey())?.status).toBe('error'),
      );
      await actAsync(() => new Promise((resolve) => setTimeout(resolve, 0)));

      expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
      // Раздел на месте: показана строка счёта.
      expect(await screen.findByText(CASH.name)).toBeInTheDocument();
      expect(screen.queryByText(LOGIN_FAILED)).not.toBeInTheDocument();
      expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
      expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(1);
    },
  );
});

describe('Выход из приложения', () => {
  it('Выход: токен удалён из хранилища, показан экран входа с кнопкой «Войти через Telegram» (без формы для разработки), навигации нет; нового запроса на вход нет', async () => {
    // Первый запрос — состояние API на главной до выхода; запрос создания — второй, висит.
    const fetchMock = stubFetch(jsonResponse(HEALTH, 200), 'hang');
    stubWindowOpen();
    renderProtected(['/'], { signedIn: true });
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(await screen.findByText('API доступен')).toBeInTheDocument();

    await userEvent
      .setup()
      .click(within(screen.getByRole('banner')).getByRole('button', { name: 'Выйти' }));

    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expectLoginScreen();
    expect(screen.queryByText('Вход для разработки')).not.toBeInTheDocument();
    expectNoAppScreens();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Экран появился после нажатия «Выйти» (кнопка исчезла вместе с оболочкой): фокус — на заголовке экрана.
    expect(screen.getByRole('heading', { level: 1, name: 'Вход' })).toHaveFocus();
    expect(address()).toHaveTextContent('/');

    // Вход — только по действию пользователя.
    await userEvent.setup().click(screen.getByRole('button', { name: LOGIN_LABEL }));
    await waitFor(() => expect(requestsTo(fetchMock, LOGIN_PATH)).toHaveLength(1));
    expect(requestsTo(fetchMock, LOGIN_PATH)[0]?.[1]?.method).toBe('POST');
  });
});

describe('Нет сети: браузер сообщает navigator.onLine === false', () => {
  // Настоящий клиент приложения с его умолчаниями: проверяется конфигурация приложения, а не тестового клиента.
  const appClient = () => new QueryClient(queryClientConfig);

  it('Вход завершается экраном «Не удалось войти» с общим сообщением и «Повторить», а не остаётся в «Открываем Telegram…»', async () => {
    onlineManager.setOnline(false);
    stubWindowOpen();
    const fetchMock = stubFetch();

    renderProtected(['/'], { queryClient: appClient() });
    await userEvent.setup().click(screen.getByRole('button', { name: LOGIN_LABEL }));

    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent(LOGIN_FAILED);
    expect(screen.queryByText('Открываем Telegram…')).not.toBeInTheDocument();
    expectNoAppScreens();
    // Запрос действительно отправлен и отклонён браузером: без networkMode «always» он ждал бы
    // сети молча — без ошибки, без «Повторить» и без отсчёта предельного времени.
    expect(requestsTo(fetchMock, LOGIN_PATH)).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/Failed to fetch/);
  });

  it('Сохранённый токен: проверка сессии завершается тем же экраном с «Повторить», токен сохранён', async () => {
    onlineManager.setOnline(false);
    tokenStorage.set('t1');
    const fetchMock = stubFetch();

    renderProtected(['/'], { queryClient: appClient() });

    // Умолчания приложения: исходная попытка и один повтор после секундной паузы.
    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2), {
      timeout: 3000,
    });
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeEnabled();
    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, ME_PATH)).toHaveLength(2);
    expect(requestsTo(fetchMock, LOGIN_PATH)).toHaveLength(0);
    expect(tokenStorage.get()).toBe('t1');
  });
});
