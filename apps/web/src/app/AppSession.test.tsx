import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { TokenResponse, UserResponse } from '../shared/api/generated/model';
import { tokenStorage } from '../shared/auth/tokenStorage';
import { accountsResponse } from '../test/accounts';
import { authorizationOf, jsonResponse, requestsTo, requestedUrls, stubFetch } from '../test/auth';
import { englishAssistiveText } from '../test/a11y';
import { renderApp } from '../test/render';
import { App } from './App';

// Обычный браузер с флагом разработки: после выхода показывается экран входа с кнопкой
// «Войти через Telegram» и формой входа для разработки под ней.
vi.mock('../app/env', () => ({ DEV_AUTH_ENABLED: true }));

const PYOTR: UserResponse = {
  id: '2f1d0c3b-7a4e-4b5c-8d6e-9f0a1b2c3d4e',
  name: 'Пётр',
  telegram_id: 43,
};

const PYOTR_TOKEN: TokenResponse = {
  access_token: 't2',
  expires_in: 604800,
  token_type: 'Bearer',
  user: PYOTR,
};

const DEV_LOGIN_TITLE = 'Вход для разработки';
const TELEGRAM_LOGIN_LABEL = 'Войти через Telegram';
const TELEGRAM_LOGIN_PATH = '/api/auth/telegram';

const banner = () => screen.getByRole('banner');
const storedToken = () => window.localStorage.getItem('budgen.access_token');

/** Тексты на латинице для вспомогательных технологий, кроме имени «Telegram» в подписи поля формы. */
const unexpectedAssistiveText = (container: HTMLElement): string[] =>
  englishAssistiveText(container).filter((text) => /[A-Za-z]/.test(text.replace(/Telegram/g, '')));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Выход из приложения в обычном браузере (флаг разработки включён)', () => {
  it('«Выйти»: токен удалён из localStorage, показаны кнопка «Войти через Telegram» и форма входа для разработки, навигации «Главная» и «Счета» нет; запросов к /api/auth/telegram не было', async () => {
    const fetchMock = stubFetch();
    renderApp(<App />, { initialEntries: ['/accounts'], signedIn: true });
    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(storedToken()).not.toBeNull();
    // Чтение списка счетов на /accounts до выхода законно; после выхода новых запросов нет.
    const requestsBeforeLogout = fetchMock.mock.calls.length;
    expect(requestsBeforeLogout).toBeGreaterThanOrEqual(1);

    await userEvent.setup().click(within(banner()).getByRole('button', { name: 'Выйти' }));

    expect(storedToken()).toBeNull();
    expect(screen.getByRole('button', { name: TELEGRAM_LOGIN_LABEL })).toBeEnabled();
    expect(screen.getByText(DEV_LOGIN_TITLE)).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Идентификатор Telegram' })).toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Главная' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Счета' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
    // Выход локальный: запросов к API нет, запрос на вход не отправляется сам.
    expect(fetchMock.mock.calls.length).toBe(requestsBeforeLogout);
    expect(requestsTo(fetchMock, TELEGRAM_LOGIN_PATH)).toHaveLength(0);
  });

  it('После выхода вход с идентификатором 43 и именем «Пётр»: в шапке «Пётр», а не «Иван Петров»', async () => {
    // Первый запрос — список счетов «Ивана Петрова» при монтировании раздела; после входа —
    // запрос входа, /api/me и снова список, уже пользователя «Пётр».
    const fetchMock = stubFetch(
      accountsResponse([]),
      jsonResponse(PYOTR_TOKEN, 200),
      jsonResponse(PYOTR, 200),
      accountsResponse([]),
    );
    renderApp(<App />, { initialEntries: ['/accounts'], signedIn: true });
    expect(within(banner()).getByText('Иван Петров')).toBeInTheDocument();
    const user = userEvent.setup();

    await user.click(within(banner()).getByRole('button', { name: 'Выйти' }));
    expect(screen.queryByText('Иван Петров')).not.toBeInTheDocument();

    await user.type(screen.getByRole('spinbutton', { name: 'Идентификатор Telegram' }), '43');
    await user.type(screen.getByRole('textbox', { name: 'Имя' }), 'Пётр');
    await user.click(screen.getByRole('button', { name: 'Войти' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(within(banner()).getByText('Пётр')).toHaveAttribute('title', 'Пётр');
    expect(screen.queryByText('Иван Петров')).not.toBeInTheDocument();
    expect(screen.queryByText(DEV_LOGIN_TITLE)).not.toBeInTheDocument();

    expect(requestedUrls(fetchMock)).toEqual([
      '/api/accounts',
      '/api/auth/dev',
      '/api/me',
      '/api/accounts',
    ]);
    const [, loginInit] = requestsTo(fetchMock, '/api/auth/dev')[0] ?? [];
    expect(loginInit?.body).toBe(JSON.stringify({ telegram_id: 43, name: 'Пётр' }));
    expect(authorizationOf(loginInit)).toBeNull();
    expect(authorizationOf(requestsTo(fetchMock, '/api/me')[0]?.[1])).toBe('Bearer t2');
    expect(storedToken()).toBe('t2');
  });

  it('Текст для вспомогательных технологий — русский: в приложении и после выхода', async () => {
    stubFetch();
    const { container } = renderApp(<App />, { initialEntries: ['/'], signedIn: true });

    expect(unexpectedAssistiveText(container)).toEqual([]);

    await userEvent.setup().click(within(banner()).getByRole('button', { name: 'Выйти' }));

    expect(unexpectedAssistiveText(container)).toEqual([]);
  });

  it('Токен выхода не восстанавливается сам: после «Выйти» форма остаётся и запросов входа нет', async () => {
    const fetchMock = stubFetch();
    const { queryClient } = renderApp(<App />, { initialEntries: ['/accounts'], signedIn: true });
    // До выхода мог быть только запрос списка счетов раздела.
    const requestsBeforeLogout = fetchMock.mock.calls.length;

    await userEvent.setup().click(within(banner()).getByRole('button', { name: 'Выйти' }));
    // Возврат в окно (фоновая перепроверка) не возвращает сессию.
    await act(async () => {
      queryClient.invalidateQueries();
    });

    expect(tokenStorage.get()).toBeNull();
    expect(screen.getByText(DEV_LOGIN_TITLE)).toBeInTheDocument();
    // Новых запросов после выхода нет.
    expect(fetchMock.mock.calls.length).toBe(requestsBeforeLogout);
    expect(requestedUrls(fetchMock).every((url) => url === '/api/accounts')).toBe(true);
  });
});
