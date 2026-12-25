import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router';

import { App } from '../../app/App';
import { LOGIN_HEADING, SIGNING_IN_MESSAGE } from '../../app/auth/messages';
import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import type { TokenResponse, UserResponse } from '../../shared/api/generated/model';
import { getTelegramInitData } from '../../shared/telegram/telegramBridge';
import { CASH, FAMILY, accountsResponse } from '../../test/accounts';
import {
  TEST_INIT_DATA,
  authorizationOf,
  jsonResponse,
  requestedUrls,
  requestsTo,
  stubFetch,
} from '../../test/auth';
import {
  BALANCES_PATH,
  OPERATIONS_PATH,
  balancesResponse,
  operationsResponse,
} from '../../test/operations';
import { renderApp } from '../../test/render';
import { ACCOUNTS_TITLE, RETRY_LABEL } from '../accounts/messages';
import {
  ACCOUNT_LOADING_MESSAGE,
  ACCOUNT_NOT_FOUND_HINT,
  ACCOUNT_NOT_FOUND_TITLE,
  ACCOUNT_TITLE,
  ADD_OPERATION_ACTION,
  BACK_TO_ACCOUNTS,
  CREATE_DIALOG_TITLE,
} from './messages';

const LIST = '/api/accounts';
const CASH_PATH = `/accounts/${CASH.id}`;

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

/** Кнопка-щуп: шаг назад в истории тестового роутера. */
function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => void navigate(-1)}>Назад</button>;
}

const currentPath = () => screen.getByRole('status', { name: 'Текущий адрес' });
const navLink = (name: string) => screen.getByRole('link', { name });

/** Настоящее приложение на `/accounts/<id>` счёта «Наличные» (с сессией или без неё). */
const renderCashPage = (signedIn = true) =>
  renderApp(
    <>
      <App />
      <LocationProbe />
      <BackButton />
    </>,
    { initialEntries: [CASH_PATH], signedIn },
  );

interface AccountListStub {
  /** Ответ списка счетов; по умолчанию — список «Наличные» и «Семейный». */
  accounts?: () => Response;
  /** Ответ списка операций счёта «Наличные»; по умолчанию — пустой список. */
  operations?: () => Response;
}

/**
 * Заглушка сети по адресу запроса: список счетов — ответом `accounts` (по умолчанию — список
 * «Наличные» и «Семейный»), итоги счёта «Наличные» (их экран запрашивает после имени) —
 * ответом по контракту, операции счёта — ответом `operations`; прочие адреса — как список счетов.
 */
const stubAccountsList = ({
  accounts = () => accountsResponse([CASH, FAMILY]),
  operations = () => operationsResponse([]),
}: AccountListStub = {}) => {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((url) => {
    const path = String(url);
    if (path === BALANCES_PATH(CASH.id)) return Promise.resolve(balancesResponse());
    if (path.startsWith(OPERATIONS_PATH(CASH.id))) {
      return Promise.resolve(operations());
    }
    return Promise.resolve(accounts());
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  // Заглушке моста возвращается умолчание (обычный браузер).
  vi.mocked(getTelegramInitData).mockReturnValue(null);
  vi.unstubAllGlobals();
});

describe('Маршрут /accounts/<id> и разрешение счёта', () => {
  it('Маршрут без входа и вход по прямой ссылке: без сессии — экран входа без имени счёта, нижней навигации и запроса списка; после входа по данным Telegram — тот же адрес, GET /api/accounts с Authorization, оболочка и имя «Наличные»', async () => {
    // Окружение Telegram: вход выполняется автоматически по данным моста.
    vi.mocked(getTelegramInitData).mockReturnValue(TEST_INIT_DATA);
    const user: UserResponse = { id: 'u-1', name: 'Иван Петров', telegram_id: 1 };
    const token: TokenResponse = {
      access_token: 'account-session',
      expires_in: 604800,
      token_type: 'Bearer',
      user,
    };
    // Вход висит, пока тест не отпустит ответ; затем — запрос пользователя и список счетов.
    let releaseLogin!: (response: Response) => void;
    const fetchMock = stubAccountsList();
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseLogin = resolve;
        }),
    );
    fetchMock.mockImplementationOnce(() => Promise.resolve(jsonResponse(user, 200)));
    renderCashPage(false);

    // Без сессии — экран входа: ни оболочки с навигацией, ни имени счёта, ни запроса списка.
    expect(screen.getByText(SIGNING_IN_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: LOGIN_HEADING })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByText(CASH.name)).not.toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/auth/telegram'));
    expect(requestsTo(fetchMock, LIST)).toHaveLength(0);

    // Вход выполнен: адрес тот же, экран счёта — внутри оболочки.
    await act(async () => {
      releaseLogin(jsonResponse(token, 200));
    });

    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();
    expect(currentPath()).toHaveTextContent(CASH_PATH);
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: BACK_TO_ACCOUNTS })).toHaveAttribute(
      'href',
      '/accounts',
    );
    expect(requestsTo(fetchMock, LIST)).toHaveLength(1);
    expect(authorizationOf(requestsTo(fetchMock, LIST)[0]?.[1])).toMatch(/^Bearer \S+$/);
  });

  it('Счёт не найден: в ответе списка нет счёта с идентификатором из адреса — «Счёт не найден», пояснение и «К счетам» без запросов операций и итогов; после «К счетам» открыт /accounts', async () => {
    const fetchMock = stubFetch(accountsResponse([FAMILY]), accountsResponse([FAMILY]));
    renderCashPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: ACCOUNT_NOT_FOUND_TITLE }),
    ).toBeInTheDocument();
    expect(screen.getByText(ACCOUNT_NOT_FOUND_HINT)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: BACK_TO_ACCOUNTS })).toHaveAttribute(
      'href',
      '/accounts',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(ACCOUNT_LOADING_MESSAGE)).not.toBeInTheDocument();
    // Единственный запрос — список счетов: операций и итогов неизвестного счёта не запрашивалось.
    expect(requestedUrls(fetchMock)).toEqual([LIST]);

    await userEvent.setup().click(screen.getByRole('link', { name: BACK_TO_ACCOUNTS }));

    expect(currentPath()).toHaveTextContent('/accounts');
    expect(
      await screen.findByRole('heading', { level: 1, name: ACCOUNTS_TITLE }),
    ).toBeInTheDocument();
  });

  it('Загрузка и ошибка определения счёта: пока ответа нет — индикатор и «Загружаем счёт…» без «Счёт не найден»; сетевой сбой — общее сообщение и «Повторить»; после повтора с ответом — имя счёта', async () => {
    // Первый запрос списка висит, пока тест не оборвёт его сетевым сбоем; повтор отвечает списком.
    let failList!: (reason: Error) => void;
    const fetchMock = stubAccountsList();
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((_resolve, reject) => {
          failList = reject;
        }),
    );
    renderCashPage();

    // Ответ ещё не получен.
    expect(screen.getByText(ACCOUNT_LOADING_MESSAGE)).toBeInTheDocument();
    expect(document.querySelector('.ant-spin[aria-busy="true"]')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: ACCOUNT_TITLE })).toBeInTheDocument();
    expect(screen.queryByText(ACCOUNT_NOT_FOUND_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Сетевой сбой.
    await act(async () => {
      failList(new TypeError('Failed to fetch'));
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    expect(screen.getByRole('button', { name: RETRY_LABEL })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: ACCOUNT_TITLE })).toBeInTheDocument();
    expect(screen.queryByText(ACCOUNT_NOT_FOUND_TITLE)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Failed to fetch');

    // Повтор успешен: показан экран счёта.
    await userEvent.setup().click(screen.getByRole('button', { name: RETRY_LABEL }));

    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, LIST)).toHaveLength(2);
  });

  it('Возврат к списку счетов: на экране счёта пункт «Счета» — текущий и ведёт на /accounts; «К счетам» ведёт на /accounts, где показан раздел «Счета»', async () => {
    // Список счетов отвечает на каждый запрос: экран счёта и раздел «Счета» открываются по несколько раз.
    stubAccountsList();
    const user = userEvent.setup();
    renderCashPage();

    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();

    // Нижняя навигация.
    expect(navLink('Счета')).toHaveAttribute('aria-current', 'page');
    expect(navLink('Главная')).not.toHaveAttribute('aria-current');
    await user.click(navLink('Счета'));
    expect(currentPath()).toHaveTextContent('/accounts');
    expect(
      await screen.findByRole('heading', { level: 1, name: ACCOUNTS_TITLE }),
    ).toBeInTheDocument();

    // Ссылка «К счетам» — с экрана счёта, куда возвращает шаг назад по истории.
    await user.click(screen.getByRole('button', { name: 'Назад' }));
    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();
    expect(currentPath()).toHaveTextContent(CASH_PATH);
    await user.click(screen.getByRole('link', { name: BACK_TO_ACCOUNTS }));

    expect(currentPath()).toHaveTextContent('/accounts');
    expect(
      await screen.findByRole('heading', { level: 1, name: ACCOUNTS_TITLE }),
    ).toBeInTheDocument();
    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('link', { name: BACK_TO_ACCOUNTS })).not.toBeInTheDocument();
  });

  it('Доступ отозван при открытом экране: список операций отвечает 404 — список счетов запрошен заново, и когда в новом ответе счёта нет — «Счёт не найден»', async () => {
    // Список счетов: первый ответ — с «Наличными» (экран открывается), повторный — без него
    // (доступ отозван). Операции счёта отвечают 404.
    const lists = [accountsResponse([CASH, FAMILY]), accountsResponse([FAMILY])];
    const fetchMock = stubAccountsList({
      accounts: () => lists.shift() ?? accountsResponse([FAMILY]),
      operations: () => jsonResponse({ detail: 'Not Found' }, 404),
    });
    renderCashPage();

    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();
    expect(requestsTo(fetchMock, LIST)).toHaveLength(1);

    // 404 списка операций → новый запрос списка счетов; счёта в ответе нет — «Счёт не найден».
    expect(
      await screen.findByRole('heading', { level: 1, name: ACCOUNT_NOT_FOUND_TITLE }),
    ).toBeInTheDocument();
    expect(screen.getByText(ACCOUNT_NOT_FOUND_HINT)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: BACK_TO_ACCOUNTS })).toHaveAttribute(
      'href',
      '/accounts',
    );
    expect(screen.queryByRole('heading', { level: 1, name: CASH.name })).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, LIST)).toHaveLength(2);
    expect(requestsTo(fetchMock, `${OPERATIONS_PATH(CASH.id)}?group=purchased`)).toHaveLength(1);
    expect(authorizationOf(requestsTo(fetchMock, LIST)[1]?.[1])).toMatch(/^Bearer \S+$/);
    expect(document.body.textContent).not.toMatch(/Not Found|404/);
  });

  it('Единственный h1 при открытом окне: открыто окно «Новая операция» — заголовков второго–шестого уровней и второго заголовка первого уровня на странице нет', async () => {
    stubAccountsList();
    const user = userEvent.setup();
    renderCashPage();
    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: ADD_OPERATION_ACTION }));
    expect(await screen.findByRole('dialog', { name: CREATE_DIALOG_TITLE })).toBeInTheDocument();

    // Заголовок окна — обычный текст: на странице по-прежнему единственный заголовок — h1
    // с именем счёта, а заголовков остальных уровней (и второго h1) нет.
    const headings = screen.getAllByRole('heading');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toBe(screen.getByRole('heading', { level: 1, name: CASH.name }));
  });
});
