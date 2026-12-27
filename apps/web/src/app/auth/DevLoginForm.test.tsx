import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';

import { App } from '../App';
import type { TokenResponse } from '../../shared/api/generated/model';
import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { tokenStorage } from '../../shared/auth/tokenStorage';
import { accountsResponse } from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import { cssRule, readFile } from '../../test/css';
import {
  IVAN,
  authorizationOf,
  emptyResponse,
  jsonResponse,
  requestsTo,
  requestedUrls,
  stubFetch,
  unauthorized,
} from '../../test/auth';
import { renderApp } from '../../test/render';

// Флаг сборки включён: форма существует только при `VITE_DEV_AUTH_ENABLED=true`.
// (Модуль флага — `src/app/env.ts`; путь в задаче `../app/env` из этого каталога не разрешается.)
vi.mock('../env', () => ({ DEV_AUTH_ENABLED: true }));

const TOKEN: TokenResponse = {
  access_token: 't1',
  expires_in: 604800,
  token_type: 'Bearer',
  user: IVAN,
};

const DEV = '/api/auth/dev';
const ME = '/api/me';
const TELEGRAM_LOGIN = '/api/auth/telegram';

const DEV_LOGIN_TITLE = 'Вход для разработки';
const TELEGRAM_LOGIN_LABEL = 'Войти через Telegram';
const TELEGRAM_ID_LABEL = 'Идентификатор Telegram';
const NAME_LABEL = 'Имя';
const STUB_DISABLED = 'Вход для разработки выключен на сервере';
const INVALID_FORM = 'Проверьте правильность заполнения формы.';
const TELEGRAM_ID_INVALID = 'Идентификатор Telegram — целое положительное число.';
const TELEGRAM_ID_REQUIRED = 'Введите идентификатор Telegram.';

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

const telegramIdInput = () => screen.getByRole('spinbutton', { name: TELEGRAM_ID_LABEL });
const nameInput = () => screen.getByRole('textbox', { name: NAME_LABEL });
const submitButton = () => screen.getByRole('button', { name: 'Войти' });
const address = () => screen.getByRole('status', { name: 'Текущий адрес' });
const storedToken = () => window.localStorage.getItem('budgen.access_token');

/** Настоящее приложение на заданном адресе: форма показывается вместо раздела. */
const renderDevApp = (initialEntries: string[] = ['/accounts']) =>
  renderApp(
    <>
      <App />
      <LocationProbe />
    </>,
    { initialEntries },
  );

/**
 * Тексты на латинице для вспомогательных технологий, кроме имени продукта «Telegram»
 * в подписи поля, заданной спецификацией (antd дублирует подпись в `title`).
 */
const assistiveText = (container: HTMLElement): string[] =>
  englishAssistiveText(container).filter((text) => /[A-Za-z]/.test(text.replace(/Telegram/g, '')));

/** Экраны приложения не показаны. */
const expectNoAppScreens = () => {
  expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Главная' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Счета' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
  // Признаки раздела «Счета»: кнопка создания и состояния списка.
  expect(screen.queryByRole('button', { name: 'Создать счёт' })).not.toBeInTheDocument();
  expect(screen.queryByText('Загружаем счета…')).not.toBeInTheDocument();
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('форма входа для разработки', () => {
  it('Показаны заголовок «Вход», текст «Вход для разработки», поля и кнопка «Войти»; ровно один h1', () => {
    stubFetch();

    const { container } = renderDevApp();

    expect(screen.getAllByRole('heading')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Вход' })).toBeInTheDocument();
    expect(screen.getByText(DEV_LOGIN_TITLE)).toBeInTheDocument();
    expect(telegramIdInput()).toBeInTheDocument();
    expect(nameInput()).toBeInTheDocument();
    // Имя — до 255 символов.
    expect(nameInput()).toHaveAttribute('maxlength', '255');
    expect(submitButton()).toBeEnabled();
    expect(assistiveText(container)).toEqual([]);
    expectNoAppScreens();
  });

  it('Форма для разработки — под кнопкой «Войти через Telegram», в отдельном блоке: главное действие выше, форма ниже', () => {
    stubFetch();

    renderDevApp();

    const loginViaTelegram = screen.getByRole('button', { name: TELEGRAM_LOGIN_LABEL });
    const formTitle = screen.getByText(DEV_LOGIN_TITLE);
    expect(
      loginViaTelegram.compareDocumentPosition(formTitle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      formTitle.compareDocumentPosition(submitButton()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Форма отделена от главного действия линией (правило читается в стилях).
    expect(formTitle.closest('.app-auth-secondary')).not.toBeNull();
    // Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
    const stylesUrl = '../styles.css';
    const css = readFile(new URL(stylesUrl, import.meta.url));
    expect(cssRule(css, '.app-auth-secondary')).toMatch(/border-top:\s*1px solid/);
    expect(assistiveText(document.body)).toEqual([]);
  });

  it('Идентификатор 42 и имя «Тест»: POST /api/auth/dev с телом и без Authorization; токен сохранён, открыт раздел «Счета» на /accounts', async () => {
    // После входа раздел «Счета» запрашивает список счетов — третий запрос.
    const fetchMock = stubFetch(
      jsonResponse(TOKEN, 200),
      jsonResponse(IVAN, 200),
      accountsResponse([]),
    );
    renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '42');
    await user.type(nameInput(), 'Тест');
    await user.click(submitButton());

    expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();

    const [url, init] = requestsTo(fetchMock, DEV)[0] ?? [];
    expect(url).toBe(DEV);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(authorizationOf(init)).toBeNull();
    expect(init?.body).toBe(JSON.stringify({ telegram_id: 42, name: 'Тест' }));

    expect(storedToken()).toBe('t1');
    expect(address()).toHaveTextContent('/accounts');
    expect(requestedUrls(fetchMock)).toEqual([DEV, ME, '/api/accounts']);
    expect(authorizationOf(requestsTo(fetchMock, ME)[0]?.[1])).toBe('Bearer t1');
    // Уведомления об ошибке после входа нет: раздел получил ответ списка.
    expect(await screen.findByText('Счетов пока нет.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Введён только идентификатор 42: тело запроса равно {"telegram_id": 42}', async () => {
    const fetchMock = stubFetch('hang');
    renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '42');
    await user.click(submitButton());

    await waitFor(() => expect(requestsTo(fetchMock, DEV)).toHaveLength(1));
    expect(requestsTo(fetchMock, DEV)[0]?.[1]?.body).toBe(JSON.stringify({ telegram_id: 42 }));
  });

  it('Имя из одних пробелов не отправляется: тело равно {"telegram_id": 42}', async () => {
    const fetchMock = stubFetch('hang');
    renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '42');
    await user.type(nameInput(), '   ');
    await user.click(submitButton());

    await waitFor(() => expect(requestsTo(fetchMock, DEV)).toHaveLength(1));
    expect(requestsTo(fetchMock, DEV)[0]?.[1]?.body).toBe(JSON.stringify({ telegram_id: 42 }));
  });

  it.each([
    ['пустое поле', '', TELEGRAM_ID_REQUIRED],
    ['0', '0', TELEGRAM_ID_INVALID],
    ['дробное 1.5', '1.5', TELEGRAM_ID_INVALID],
    ['отрицательное -5', '-5', TELEGRAM_ID_INVALID],
  ])(
    'Неверный идентификатор (%s): сообщение на русском под полем, запросов к API нет',
    async (_name, typed, message) => {
      const fetchMock = stubFetch();
      const { container } = renderDevApp();
      const user = userEvent.setup();

      if (typed !== '') await user.type(telegramIdInput(), typed);
      await user.click(submitButton());

      // Сообщение — под полем, внутри элемента формы; латиницы в нём нет.
      const error = await screen.findByText(message);
      expect(error).toHaveClass('ant-form-item-explain-error');
      expect(error.closest('.ant-form-item')).toBe(telegramIdInput().closest('.ant-form-item'));
      // Латиницы, кроме имени «Telegram», в сообщении нет.
      expect(message.replace(/Telegram/g, '')).not.toMatch(/[A-Za-z]/);
      expect(fetchMock).not.toHaveBeenCalled();
      expectNoAppScreens();
      expect(assistiveText(container)).toEqual([]);
    },
  );

  it('Ответ 404: «Вход для разработки выключен на сервере», форма осталась, токена нет, экранов приложения нет', async () => {
    const fetchMock = stubFetch(jsonResponse({ detail: 'Not Found' }, 404));
    const { container } = renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '1');
    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(STUB_DISABLED);
    expect(container.textContent).not.toMatch(/Not Found|404/);
    expect(telegramIdInput()).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
    expect(storedToken()).toBeNull();
    expect(requestsTo(fetchMock, ME)).toHaveLength(0);
    expectNoAppScreens();
    expect(assistiveText(container)).toEqual([]);
  });

  it('Ответ 422: «Проверьте правильность заполнения формы.», форма осталась, запросов к /api/me нет', async () => {
    const fetchMock = stubFetch(
      jsonResponse(
        { detail: [{ loc: ['body', 'telegram_id'], msg: 'Input should be greater than 0' }] },
        422,
      ),
    );
    const { container } = renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '1');
    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(INVALID_FORM);
    expect(container.textContent).not.toMatch(/Input should be|422/);
    expect(submitButton()).toBeEnabled();
    expect(storedToken()).toBeNull();
    expect(requestsTo(fetchMock, ME)).toHaveLength(0);
    expectNoAppScreens();
  });

  it.each([
    ['502 без тела', () => emptyResponse(502)],
    ['сетевой сбой', () => new TypeError('Failed to fetch')],
  ])('%s: общее сообщение, форма осталась', async (_name, outcome) => {
    const fetchMock = stubFetch(outcome());
    const { container } = renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '1');
    await user.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    expect(container.textContent).not.toMatch(/Failed to fetch|Bad Gateway|502/);
    expect(submitButton()).toBeEnabled();
    expect(storedToken()).toBeNull();
    expect(requestsTo(fetchMock, DEV)).toHaveLength(1);
    expect(requestsTo(fetchMock, ME)).toHaveLength(0);
    expectNoAppScreens();
  });

  it('После отказа повторная отправка убирает сообщение и завершается входом', async () => {
    // Четвёртый ответ — список счетов раздела, открывшегося после входа (уведомления об ошибке нет).
    const fetchMock = stubFetch(
      jsonResponse({ detail: 'Not Found' }, 404),
      jsonResponse(TOKEN, 200),
      jsonResponse(IVAN, 200),
      accountsResponse([]),
    );
    renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '1');
    await user.click(submitButton());
    await screen.findByRole('alert');

    await user.click(submitButton());

    expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, DEV)).toHaveLength(2);
    expect(storedToken()).toBe('t1');
    expect(await screen.findByText('Счетов пока нет.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Двойной клик во время запроса: один запрос, кнопка заблокирована', async () => {
    const fetchMock = stubFetch('hang');
    renderDevApp();
    const user = userEvent.setup();
    await user.type(telegramIdInput(), '7');

    await user.dblClick(submitButton());

    await waitFor(() => expect(requestsTo(fetchMock, DEV)).toHaveLength(1));
    expect(submitButton()).toBeDisabled();
    await user.click(submitButton());
    expect(requestsTo(fetchMock, DEV)).toHaveLength(1);
  });

  it('Сохранённый токен и ответ 401 на /api/me: ровно один запрос /api/me, токен удалён, показан экран входа с формой и уведомлением о завершённой сессии, экранов приложения нет', async () => {
    tokenStorage.set('t-old');
    const fetchMock = stubFetch(unauthorized());

    renderDevApp();

    expect(await screen.findByText(DEV_LOGIN_TITLE)).toBeInTheDocument();
    expect(requestsTo(fetchMock, ME)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(authorizationOf(requestsTo(fetchMock, ME)[0]?.[1])).toBe('Bearer t-old');
    expect(storedToken()).toBeNull();
    expect(telegramIdInput()).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Сессия завершилась. Войдите заново.');
    // Запрос на вход не отправляется без действия пользователя.
    expect(requestsTo(fetchMock, TELEGRAM_LOGIN)).toHaveLength(0);
    expectNoAppScreens();
  });

  it('localStorage недоступен для записи: вход завершается показом приложения, падения нет', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    stubFetch(jsonResponse(TOKEN, 200), jsonResponse(IVAN, 200), accountsResponse([]));
    renderDevApp();
    const user = userEvent.setup();

    await user.type(telegramIdInput(), '42');
    await user.click(submitButton());

    expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    expect(await screen.findByText('Счетов пока нет.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Токен действует из памяти до перезагрузки.
    expect(tokenStorage.get()).toBe('t1');
    tokenStorage.clear();
  });
});
