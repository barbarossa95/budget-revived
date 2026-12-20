import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { useLocation } from 'react-router';

import { App } from '../../app/App';
import { SERVER_UNREACHABLE_MESSAGE, UNEXPECTED_RESPONSE_MESSAGE } from '../../shared/api/errors';
import type { TokenResponse, UserResponse } from '../../shared/api/generated/model';
import { getTelegramInitData } from '../../shared/telegram/telegramBridge';
import { FAMILY, accountsResponse, row } from '../../test/accounts';
import {
  TEST_INIT_DATA,
  authorizationOf,
  jsonResponse,
  requestsTo,
  stubFetch,
} from '../../test/auth';
import { renderApp } from '../../test/render';
import { joinedResponse } from '../../test/sharing';

const JOIN = '/api/invites/join';

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

const currentPath = () => screen.getByRole('status', { name: 'Текущий адрес' });

/** Настоящее приложение (в `StrictMode`, как в `main.tsx`) на заданном адресе. */
const renderJoinApp = (path: string, signedIn: boolean) =>
  renderApp(
    <StrictMode>
      <App />
      <LocationProbe />
    </StrictMode>,
    { initialEntries: [path], signedIn },
  );

const joinRequest = (fetchMock: ReturnType<typeof stubFetch>) => {
  const call = requestsTo(fetchMock, JOIN)[0];
  return { url: String(call?.[0]), init: call?.[1] };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Присоединение по ссылке', () => {
  it('Успешное присоединение: один POST с токеном телом и Authorization; после 200 — /accounts с «Общий счёт» и уведомлением; токена на экране и в консоли нет', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error'] as const).map((method) =>
      vi.spyOn(console, method),
    );
    // Первый запрос присоединения висит, пока тест не отпустит ответ.
    let release!: (response: Response) => void;
    // Список счетов отвечает всегда свежим ответом (в StrictMode раздел монтируется дважды —
    // два GET), запрос присоединения — только вручную.
    const fetchMock = stubFetch().mockImplementation(() =>
      Promise.resolve(accountsResponse([FAMILY])),
    );
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    renderJoinApp('/join/t', true);

    // Пока ответ не получен: заголовок и ожидание, ровно один запрос — StrictMode его не дублирует.
    expect(screen.getByRole('heading', { level: 1, name: 'Присоединение к счёту' })).toBeVisible();
    expect(screen.getByText('Присоединяемся к счёту…')).toBeInTheDocument();
    expect(requestsTo(fetchMock, JOIN)).toHaveLength(1);
    const { url, init } = joinRequest(fetchMock);
    expect(url).toBe(JOIN);
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{"token":"t"}');
    expect(authorizationOf(init)).toMatch(/^Bearer /);

    await act(async () => {
      release(joinedResponse(FAMILY));
    });

    expect(await screen.findByText('Вы присоединились к счёту «Семейный»')).toBeInTheDocument();
    expect(currentPath()).toHaveTextContent('/accounts');
    expect(await screen.findAllByRole('listitem')).toHaveLength(1);
    expect(row('Семейный')).toHaveTextContent('Общий счёт');
    expect(requestsTo(fetchMock, JOIN)).toHaveLength(1);
    expect(requestsTo(fetchMock, '/api/accounts').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('heading', { level: 1, name: 'Присоединение к счёту' })).toBeNull();
    // Токена нет в тексте содержимого и ни в одном вызове журнала консоли.
    expect(screen.getByRole('main').textContent ?? '').not.toContain('t');
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'Ссылка недействительна или отозвана'],
    [409, 'Это ссылка на ваш собственный счёт'],
  ])(
    'Недействительная ссылка и свой счёт: ответ %i — «%s» и «К счетам» без повторного запроса',
    async (status, title) => {
      const fetchMock = stubFetch(jsonResponse({ detail: 'Not Found' }, status));
      renderJoinApp('/join/t', true);

      expect(await screen.findByText(title)).toBeInTheDocument();
      expect(within(screen.getByRole('alert')).getByText(title)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/Not Found|40[49]/);
      expect(requestsTo(fetchMock, JOIN)).toHaveLength(1);

      await userEvent.setup().click(screen.getByRole('button', { name: 'К счетам' }));

      expect(currentPath()).toHaveTextContent('/accounts');
      expect(await screen.findByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
      expect(requestsTo(fetchMock, JOIN)).toHaveLength(1);
    },
  );

  it('Нет связи и повтор: общее сообщение и «Повторить»; ответ не по контракту; повтор в полёте — один запрос; после 200 — /accounts', async () => {
    // Третий запрос присоединения висит, пока тест не отпустит ответ.
    let release!: (response: Response) => void;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(accountsResponse([FAMILY])));
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    fetchMock.mockImplementationOnce(() => Promise.resolve(new Response(null, { status: 200 })));
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderJoinApp('/join/t', true);

    expect(await screen.findByText('Не удалось присоединиться к счёту')).toBeInTheDocument();
    expect(screen.getByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'К счетам' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Failed to fetch');

    // Ответ 200 с пустым телом — не по контракту.
    await user.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText(UNEXPECTED_RESPONSE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeEnabled();
    expect(requestsTo(fetchMock, JOIN)).toHaveLength(2);

    // Повтор в полёте: двойное нажатие — один новый запрос, кнопка недоступна.
    await user.dblClick(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => expect(requestsTo(fetchMock, JOIN)).toHaveLength(3));
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeDisabled();
    expect(screen.getByText('Не удалось присоединиться к счёту')).toBeInTheDocument();
    expect(screen.queryByText('Присоединяемся к счёту…')).not.toBeInTheDocument();

    await act(async () => {
      release(joinedResponse(FAMILY));
    });

    expect(await screen.findByText('Вы присоединились к счёту «Семейный»')).toBeInTheDocument();
    expect(requestsTo(fetchMock, JOIN)).toHaveLength(3);
  });

  it('Вход по ссылке-приглашению: без сессии — экран входа без запроса; после входа по данным Telegram — тот же адрес, запрос присоединения, затем /accounts с уведомлением', async () => {
    vi.mocked(getTelegramInitData).mockReturnValue(TEST_INIT_DATA);
    const user: UserResponse = { id: 'u-1', name: 'Иван Петров', telegram_id: 1 };
    const token: TokenResponse = {
      access_token: 'joined-session',
      expires_in: 604800,
      token_type: 'Bearer',
      user,
    };
    // Вход и присоединение висят, пока тест не отпустит их ответы.
    let releaseLogin!: (response: Response) => void;
    let releaseJoin!: (response: Response) => void;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(accountsResponse([FAMILY])));
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseLogin = resolve;
        }),
    );
    fetchMock.mockImplementationOnce(() => Promise.resolve(jsonResponse(user, 200)));
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseJoin = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderJoinApp('/join/t', false);

    // Без сессии — экран входа: ни оболочки, ни навигации, ни запроса присоединения.
    expect(screen.getByText('Выполняется вход…')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Вход' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Присоединение к счёту' }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/auth/telegram'));
    expect(requestsTo(fetchMock, JOIN)).toHaveLength(0);

    // Вход выполнен: адрес тот же, присоединение идёт внутри оболочки.
    await act(async () => {
      releaseLogin(jsonResponse(token, 200));
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Присоединение к счёту' }),
    ).toBeInTheDocument();
    expect(currentPath()).toHaveTextContent('/join/t');
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, JOIN)).toHaveLength(1));
    expect(joinRequest(fetchMock).init?.body).toBe('{"token":"t"}');

    await act(async () => {
      releaseJoin(joinedResponse(FAMILY));
    });

    expect(await screen.findByText('Вы присоединились к счёту «Семейный»')).toBeInTheDocument();
    expect(currentPath()).toHaveTextContent('/accounts');
  });
});
