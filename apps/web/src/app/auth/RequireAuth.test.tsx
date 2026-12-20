import { QueryClient, onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';

import { App } from '../App';
import { queryClientConfig } from '../queryClient';
import { getGetMeQueryKey } from '../../shared/api/generated';
import type { HealthResponse, TokenResponse } from '../../shared/api/generated/model';
import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { REQUEST_TIMEOUT_MS } from '../../shared/api/mutator';
import { tokenStorage } from '../../shared/auth/tokenStorage';
import { getTelegramInitData } from '../../shared/telegram/telegramBridge';
import { CASH, accountsResponse } from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import { cssRule, readFile } from '../../test/css';
import {
  IVAN,
  LogoutButton,
  TEST_INIT_DATA,
  advanceTimers,
  emptyResponse,
  jsonResponse,
  requestsTo,
  requestedUrls,
  stubFetch,
  unauthorized,
} from '../../test/auth';
import { renderApp } from '../../test/render';

const HEALTH: HealthResponse = { status: 'ok', database: 'ok' };

const TOKEN: TokenResponse = {
  access_token: 't1',
  expires_in: 604800,
  token_type: 'Bearer',
  user: IVAN,
};

const LOGIN = '/api/auth/telegram';
const ME = '/api/me';
const ACCOUNTS = '/api/accounts';

const SIGNING_IN = 'Выполняется вход…';
const LOGIN_FAILED = 'Не удалось войти';
const TELEGRAM_REQUIRED = 'Откройте приложение в Telegram';
const INIT_DATA_REJECTED =
  'Данные входа Telegram недействительны или устарели. Закройте и откройте приложение заново.';
const SESSION_ENDED = 'Сессия завершилась. Войдите заново.';
const SIGNED_OUT = 'Чтобы продолжить, войдите в аккаунт.';

/** Тексты экранов входа — их не должно быть на экране вошедшего. */
const LOGIN_SCREEN_TEXTS = [
  SIGNING_IN,
  LOGIN_FAILED,
  TELEGRAM_REQUIRED,
  'Вход для разработки',
  'Budgen Revived — это Mini App. Откройте его в Telegram.',
];

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

const address = () => screen.getByRole('status', { name: 'Текущий адрес' });

const inTelegram = () => vi.mocked(getTelegramInitData).mockReturnValue(TEST_INIT_DATA);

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

/** Экран входа: ровно один заголовок уровня 1 с данным текстом; вспомогательный текст — русский. */
const expectLoginScreen = (title: string) => {
  const headings = screen.getAllByRole('heading');
  expect(headings).toHaveLength(1);
  expect(headings[0]).toBe(screen.getByRole('heading', { level: 1, name: title }));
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
  expect(screen.queryByRole('button', { name: 'Войти' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 1, name: 'Вход' })).not.toBeInTheDocument();
};

/** Ширина окна тестового окружения: тест узкого экрана меняет её — после теста возвращается. */
const INITIAL_INNER_WIDTH = window.innerWidth;

afterEach(() => {
  // В файле есть и Telegram-, и браузерные случаи: заглушке возвращается умолчание.
  vi.mocked(getTelegramInitData).mockReturnValue(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.innerWidth = INITIAL_INNER_WIDTH;
  // Тесты «нет сети» снимают признак онлайна — возвращаем, чтобы он не перетёк в другие тесты.
  onlineManager.setOnline(true);
});

describe('Экран без Telegram: без сессии, вне Telegram и без флага разработки', () => {
  it('Открыт в обычном браузере: на / показан «Откройте приложение в Telegram»; навигации и текстов разделов нет, запросов входа нет', () => {
    const fetchMock = stubFetch();

    renderProtected(['/']);

    expect(screen.getAllByText(TELEGRAM_REQUIRED)).toHaveLength(2);
    expectLoginScreen(TELEGRAM_REQUIRED);
    expectNoAppScreens();
    // Флаг разработки выключен (env не подменён): формы для разработки нет.
    expect(screen.queryByText('Вход для разработки')).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(address()).toHaveTextContent('/');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Открыт адрес раздела: на /accounts показан тот же экран, без падения и без признаков раздела «Счета»; запросов нет', () => {
    const fetchMock = stubFetch();

    renderProtected(['/accounts']);

    expect(screen.getAllByText(TELEGRAM_REQUIRED)).toHaveLength(2);
    expectLoginScreen(TELEGRAM_REQUIRED);
    expectNoAppScreens();
    expect(screen.queryByText('Вход для разработки')).not.toBeInTheDocument();
    expect(address()).toHaveTextContent('/accounts');
    // Список счетов не запрашивается: раздел не показывается.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('На /unknown показан тот же экран, текста «Страница не найдена» нет', () => {
    const fetchMock = stubFetch();

    renderProtected(['/unknown']);

    expect(screen.getAllByText(TELEGRAM_REQUIRED)).toHaveLength(2);
    expectLoginScreen(TELEGRAM_REQUIRED);
    expectNoAppScreens();
    expect(address()).toHaveTextContent('/unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Узкий экран до входа: без сессии при 360 px открыт / — экран входа отрендерен, в стилях (включая экраны входа) нет фиксированных ширин больше 320 px', () => {
    stubFetch();
    window.innerWidth = 360;

    renderProtected(['/']);

    expect(screen.getAllByText(TELEGRAM_REQUIRED)).toHaveLength(2);
    expectLoginScreen(TELEGRAM_REQUIRED);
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

describe('Состояние входа в Telegram', () => {
  it('Открыт раздел без входа: без токена сплэш «Выполняется вход…» на /accounts виден уже при первом рендере (синхронно); навигации и признаков раздела «Счета» нет', () => {
    inTelegram();
    stubFetch('hang');

    renderProtected(['/accounts']);

    const splash = screen.getByText(SIGNING_IN);
    expect(splash).toBeInTheDocument();
    expect(splash.closest('[role="status"]')).not.toBeNull();
    expectLoginScreen('Вход');
    expectNoAppScreens();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
  });
});

describe('Глубокие ссылки сохраняются после входа', () => {
  it('Вход по глубокой ссылке: на /accounts вход отвечает 200, /api/me — 200 → заголовок «Счета», адрес /accounts', async () => {
    inTelegram();
    const fetchMock = stubFetch(
      jsonResponse(TOKEN, 200),
      jsonResponse(IVAN, 200),
      accountsResponse([]),
    );

    renderProtected(['/accounts']);

    expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(address()).toHaveTextContent('/accounts');
    // Раздел открывается по своему запросу: список счетов — после входа и проверки сессии.
    await waitFor(() => expect(requestedUrls(fetchMock)).toEqual([LOGIN, ME, ACCOUNTS]));
    expect(await screen.findByText('Счетов пока нет.')).toBeInTheDocument();
    expectNoLoginScreens();
  });

  it('Неизвестный адрес: на /unknown после входа — «Страница не найдена» на /unknown', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200));

    renderProtected(['/unknown']);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Страница не найдена' }),
    ).toBeInTheDocument();
    expect(address()).toHaveTextContent('/unknown');
    expect(requestedUrls(fetchMock)).toEqual([LOGIN, ME]);
    expectNoLoginScreens();
  });
});

describe('Экран входа не показывается вошедшим', () => {
  it.each([
    ['/', ['/api/health']],
    ['/accounts', [ACCOUNTS]],
    ['/unknown', []],
  ])(
    'Сессия сохранена, мост даёт initData: на %s запросов входа нет и нет ни одного текста экранов входа',
    async (path, expectedUrls) => {
      inTelegram();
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
      expect(requestsTo(fetchMock, LOGIN)).toHaveLength(0);
      expect(requestsTo(fetchMock, ME)).toHaveLength(0);
    },
  );
});

describe('Отказ входа в Telegram', () => {
  it('Ответ 401: «Не удалось войти», подсказка о данных Telegram и «Повторить»; нажатие отправляет второй запрос', async () => {
    inTelegram();
    const fetchMock = stubFetch(unauthorized(), 'hang');

    renderProtected(['/']);

    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));
    expect(screen.getByText(INIT_DATA_REJECTED)).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Повторить' });
    expectLoginScreen(LOGIN_FAILED);
    expectNoAppScreens();
    // Появление отказа объявляется скринридером: результат — живая область alert.
    expect(screen.getByRole('alert')).toHaveTextContent(LOGIN_FAILED);
    // Код состояния и `detail` ответа на экране нет.
    expect(document.body.textContent).not.toMatch(/401|Недействительные данные входа Telegram/);

    await userEvent.setup().click(retry);

    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(2));
    expect(screen.getByText(SIGNING_IN)).toBeInTheDocument();
  });

  it('Двойной клик по «Повторить»: один повторный запрос входа, а не два', async () => {
    inTelegram();
    const fetchMock = stubFetch(unauthorized(), 'hang');
    renderProtected(['/']);
    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));

    // Реальные клики — отдельные события: между ними React уже перерисовывает экран. Здесь
    // закреплено пользовательское поведение; два вызова в одном тике проверяет telegramLogin.test.tsx.
    await userEvent.setup().dblClick(screen.getByRole('button', { name: 'Повторить' }));

    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(2);
    expect(screen.getByText(SIGNING_IN)).toBeInTheDocument();
  });

  it('Сетевой сбой: «Не удалось войти» с общим сообщением и «Повторить», технических строк нет', async () => {
    inTelegram();
    stubFetch(new TypeError('Failed to fetch'));

    renderProtected(['/']);

    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expectLoginScreen(LOGIN_FAILED);
    expect(document.body.textContent).not.toMatch(/Failed to fetch/);
  });

  it('Сессия аннулирована после выполненного автоматического входа: «Не удалось войти», «Сессия завершилась. Войдите заново.», «Повторить»', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(TOKEN, 200), unauthorized());

    renderProtected(['/']);

    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));
    expect(screen.getByText(SESSION_ENDED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expectLoginScreen(LOGIN_FAILED);
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
  });

  it('Зависший запрос входа: через 25 секунд вместо «Выполняется вход…» — «Не удалось войти», общее сообщение и «Повторить»', async () => {
    vi.useFakeTimers();
    inTelegram();
    const fetchMock = stubFetch('hang');

    renderProtected(['/']);
    await advanceTimers(0);

    expect(screen.getByText(SIGNING_IN)).toBeInTheDocument();
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);

    await advanceTimers(REQUEST_TIMEOUT_MS);
    // Уведомление о результате мутации приходит следующим тиком диспетчера запросов.
    await advanceTimers(1);

    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2);
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expectLoginScreen(LOGIN_FAILED);
    expectNoAppScreens();
  });
});

describe('Сбой проверки сессии', () => {
  it('Сохранённый токен и /api/me 500 без тела: «Не удалось войти» с общим сообщением; «Повторить» отправляет второй /api/me, после ответа 200 показано приложение', async () => {
    tokenStorage.set('t1');
    const fetchMock = stubFetch(
      emptyResponse(500),
      jsonResponse(IVAN, 200),
      jsonResponse(HEALTH, 200),
    );

    renderProtected(['/']);

    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expectLoginScreen(LOGIN_FAILED);
    expectNoAppScreens();
    expect(requestsTo(fetchMock, ME)).toHaveLength(1);
    expect(tokenStorage.get()).toBe('t1');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Повторить' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(requestsTo(fetchMock, ME)).toHaveLength(2);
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

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      });
      await waitFor(() =>
        expect(queryClient.getQueryState(getGetMeQueryKey())?.status).toBe('error'),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
      // Раздел на месте: показана строка счёта.
      expect(await screen.findByText(CASH.name)).toBeInTheDocument();
      expect(screen.queryByText(LOGIN_FAILED)).not.toBeInTheDocument();
      expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
      expect(requestsTo(fetchMock, ME)).toHaveLength(1);
    },
  );
});

describe('Выход в Telegram', () => {
  it('logout(): «Вход» и «Войти»; нажатие отправляет запрос входа', async () => {
    inTelegram();
    const fetchMock = stubFetch(jsonResponse(IVAN, 200), jsonResponse(HEALTH, 200), 'hang');

    renderApp(
      <>
        <App />
        <LogoutButton />
      </>,
      { initialEntries: ['/'], signedIn: true },
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Завершить сеанс' }));

    expect(window.localStorage.getItem('budgen.access_token')).toBeNull();
    expect(screen.getByRole('button', { name: 'Войти' })).toBeInTheDocument();
    expect(screen.getByText(SIGNED_OUT)).toBeInTheDocument();
    expectLoginScreen('Вход');
    // Экран появился после нажатия «Выйти» (кнопка исчезла вместе с оболочкой): фокус — на заголовке экрана.
    expect(screen.getByRole('heading', { level: 1, name: 'Вход' })).toHaveFocus();
    expectNoAppScreens();
    // Нового запроса входа нет — только по кнопке.
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(0);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Войти' }));

    await waitFor(() => expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1));
    expect(requestsTo(fetchMock, LOGIN)[0]?.[1]?.method).toBe('POST');
  });
});

describe('Нет сети: браузер сообщает navigator.onLine === false', () => {
  // Настоящий клиент приложения с его умолчаниями: проверяется конфигурация приложения, а не тестового клиента.
  const appClient = () => new QueryClient(queryClientConfig);

  it('В Telegram вход завершается экраном «Не удалось войти» с общим сообщением и «Повторить», а не остаётся в «Выполняется вход…»', async () => {
    onlineManager.setOnline(false);
    inTelegram();
    const fetchMock = stubFetch();

    renderProtected(['/'], { queryClient: appClient() });

    await waitFor(() => expect(screen.getAllByText(LOGIN_FAILED)).toHaveLength(2));
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(LOGIN_FAILED);
    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expectNoAppScreens();
    // Запрос действительно отправлен и отклонён браузером: без networkMode «always» он ждал бы
    // сети молча — без ошибки, без «Повторить» и без отсчёта предельного времени.
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(1);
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
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.queryByText(SIGNING_IN)).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, ME)).toHaveLength(2);
    expect(requestsTo(fetchMock, LOGIN)).toHaveLength(0);
    expect(tokenStorage.get()).toBe('t1');
  });
});
