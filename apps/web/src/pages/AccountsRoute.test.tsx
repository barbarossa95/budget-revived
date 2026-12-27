import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { App } from '../app/App';
import type { HealthResponse } from '../shared/api/generated/model';
import { CASH, CARD, accountsResponse, renderAccountApp } from '../test/accounts';
import {
  authorizationOf,
  emptyResponse,
  jsonResponse,
  requestsTo,
  stubFetch,
  unauthorized,
  waitForSessionEndedScreen,
} from '../test/auth';
import { renderApp } from '../test/render';

// Настоящее приложение в обычном браузере без флага разработки: без сессии показывается экран
// входа с кнопкой «Войти через Telegram» (запрос на вход не отправляется сам).

const LIST = '/api/accounts';
const CASH_URL = `${LIST}/${CASH.id}`;

const HEALTH: HealthResponse = { status: 'ok', database: 'ok' };

/** «Метод + адрес» всех запросов. */
const requestLines = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`);

const createButton = () => screen.getByRole('button', { name: 'Создать счёт' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Раздел «Счета» доступен только вошедшим', () => {
  it('Открыт раздел без входа: на /accounts показан только экран входа; заголовка «Счета», кнопки «Создать счёт» и имён счетов нет, запроса к /api/accounts не было', () => {
    const fetchMock = stubFetch();

    renderApp(<App />, { initialEntries: ['/accounts'] });

    expect(screen.getByRole('heading', { level: 1, name: 'Вход' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Войти через Telegram' })).toBeEnabled();
    expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать счёт' })).not.toBeInTheDocument();
    expect(screen.queryByText('Загружаем счета…')).not.toBeInTheDocument();
    expect(screen.queryByText(CASH.name)).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Открыт раздел с сохранённой сессией: показан заголовок «Счета» и строка счёта; единственный запрос — GET /api/accounts с Authorization: Bearer', async () => {
    const fetchMock = stubFetch(accountsResponse([CASH]));

    renderAccountApp();

    expect(await screen.findByText('Наличные')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(screen.getByText('Ваш счёт')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestLines(fetchMock)).toEqual([`GET ${LIST}`]);
    expect(authorizationOf(fetchMock.mock.calls[0]?.[1])).toMatch(/^Bearer \S+$/);
  });
});

describe('Ответ 401 в разделе «Счета» обрабатывает поток входа', () => {
  it('Сессия истекла при загрузке списка: 401 на GET /api/accounts — ровно один такой запрос, токен удалён, показан экран входа, уведомления раздела нет', async () => {
    const fetchMock = stubFetch(unauthorized());

    renderAccountApp();

    await waitForSessionEndedScreen();
    expect(requestsTo(fetchMock, LIST)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('budgen.access_token')).toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    // Проверка сессии создана без сети: повторных /api/me не было.
    expect(requestsTo(fetchMock, '/api/me')).toHaveLength(0);
  });
});

describe('Список счетов отражает состояние сервера', () => {
  it('Повторное открытие раздела: переход «Главная» → «Счета» отправляет новый GET /api/accounts; на время ответа строка счёта остаётся', async () => {
    const fetchMock = stubFetch(accountsResponse([CASH]), jsonResponse(HEALTH, 200), 'hang');
    renderAccountApp();
    await screen.findByText('Наличные');
    const user = userEvent.setup();

    await user.click(screen.getByRole('link', { name: 'Главная' }));
    expect(await screen.findByText('API доступен')).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Счета' }));

    // Второй запрос списка отправлен и висит; показанные строки остаются прежними.
    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toHaveLength(2));
    expect(screen.getByText('Наличные')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByText('Загружаем счета…')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
  });
});

describe('Счета запрашиваются через сгенерированный клиент', () => {
  it('Только адреса контракта: загрузка списка, создание, переименование и удаление — ровно четыре пары «метод + адрес», каждый запрос с Authorization: Bearer', async () => {
    const renamedCash = { ...CASH, name: 'Накопления' };
    const fetchMock = stubFetch(
      accountsResponse([CARD]),
      jsonResponse(CASH, 201),
      accountsResponse([CASH, CARD]),
      jsonResponse(renamedCash, 200),
      accountsResponse([renamedCash, CARD]),
      emptyResponse(204),
      accountsResponse([CARD]),
    );
    renderAccountApp();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    const dialog = () => within(screen.getByRole('dialog'));

    // Создание.
    await user.click(createButton());
    await user.type(dialog().getByRole('textbox', { name: 'Название' }), 'Наличные');
    await user.click(dialog().getByRole('button', { name: 'Создать' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Переименовать счёт «Наличные»' }),
      ).toBeInTheDocument(),
    );

    // Переименование.
    await user.click(screen.getByRole('button', { name: 'Переименовать счёт «Наличные»' }));
    const nameField = dialog().getByRole('textbox', { name: 'Название' });
    await user.clear(nameField);
    await user.type(nameField, 'Накопления');
    await user.click(dialog().getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Удалить счёт «Накопления»' })).toBeInTheDocument(),
    );

    // Удаление.
    await user.click(screen.getByRole('button', { name: 'Удалить счёт «Накопления»' }));
    await user.click(dialog().getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(screen.queryByText('Накопления')).not.toBeInTheDocument());

    // Только адреса операций счетов из контракта — и никаких других.
    expect([...new Set(requestLines(fetchMock))]).toEqual([
      `GET ${LIST}`,
      `POST ${LIST}`,
      `PATCH ${CASH_URL}`,
      `DELETE ${CASH_URL}`,
    ]);
    expect(requestLines(fetchMock)).toHaveLength(7);
    for (const [, init] of fetchMock.mock.calls) {
      expect(authorizationOf(init)).toMatch(/^Bearer \S+$/);
    }
  });
});
