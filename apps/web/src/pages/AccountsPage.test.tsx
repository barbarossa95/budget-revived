import { focusManager } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import {
  REQUEST_FAILED_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
  UNEXPECTED_RESPONSE_MESSAGE,
} from '../shared/api/errors';
import {
  ALL_ACCOUNTS,
  CARD,
  CASH,
  OWNER_ACCOUNTS,
  accountsResponse,
  renderAccountApp,
  row,
  rows,
} from '../test/accounts';
import { englishAssistiveText } from '../test/a11y';
import { cssRule, pixels, readFile } from '../test/css';
import { authorizationOf, emptyResponse, jsonResponse, requestsTo, stubFetch } from '../test/auth';

const LIST = '/api/accounts';

const retryButton = () => screen.getByRole('button', { name: 'Повторить' });
const createButton = () => screen.getByRole('button', { name: 'Создать счёт' });
const listItems = () => screen.getAllByRole('listitem');

/** Имена счетов в порядке списка. */
const rowNames = (): string[] =>
  listItems().map((item) => item.querySelector('.accounts-row__name')?.textContent ?? '');

/** Пользователь ушёл из приложения и вернулся — показанный список обновляется. */
const returnToApp = async () => {
  focusManager.setFocused(false);
  focusManager.setFocused(true);
};

/**
 * Инварианты раздела в любом состоянии: единственный заголовок — h1 «Счета», текст
 * для вспомогательных технологий — русский, видимый текст содержимого — без латиницы
 * (технических строк нет).
 */
const expectSectionInvariants = (container: HTMLElement) => {
  const headings = screen.getAllByRole('heading');
  expect(headings).toHaveLength(1);
  expect(headings[0]).toBe(screen.getByRole('heading', { level: 1, name: 'Счета' }));
  expect(englishAssistiveText(container)).toEqual([]);
  expect(screen.getByRole('main').textContent ?? '').not.toMatch(/[A-Za-z]/);
};

afterEach(() => {
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
});

describe('Список счетов на экране', () => {
  it('Счета владельца: по строке на каждый счёт в порядке ответа, в каждой — имя и «Ваш счёт»; запрос с Authorization', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
    const { container } = renderAccountApp();

    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
    expect(rowNames()).toEqual(['Наличные', 'Карта']);
    expect(row('Наличные')).toHaveTextContent('Ваш счёт');
    expect(row('Карта')).toHaveTextContent('Ваш счёт');
    expect(screen.getAllByText('Ваш счёт')).toHaveLength(2);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(LIST);
    expect(authorizationOf(fetchMock.mock.calls[0]?.[1])).toMatch(/^Bearer \S+$/);
    expectSectionInvariants(container);
  });

  it('Общий счёт: строка «Семейный» с меткой «Общий счёт»', async () => {
    stubFetch(accountsResponse(ALL_ACCOUNTS));
    const { container } = renderAccountApp();

    await screen.findByText('Семейный');
    expect(row('Семейный')).toHaveTextContent('Общий счёт');
    expect(screen.getAllByText('Общий счёт')).toHaveLength(1);
    expect(listItems()).toHaveLength(3);
    expectSectionInvariants(container);
  });

  it('Порядок сервера, а не алфавит: «Наличные» раньше «Карта»', async () => {
    stubFetch(accountsResponse(OWNER_ACCOUNTS));
    renderAccountApp();

    await screen.findByText('Карта');
    expect(rowNames()).toEqual(['Наличные', 'Карта']);
    // По алфавиту было бы «Карта», «Наличные»; в документе «Карта» стоит после «Наличные».
    expect(
      row('Наличные').compareDocumentPosition(row('Карта')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('Одинаковые имена: два счёта «Наличные» — две строки', async () => {
    stubFetch(accountsResponse([CASH, { ...CARD, name: 'Наличные' }]));
    renderAccountApp();

    await screen.findAllByRole('listitem');
    expect(listItems()).toHaveLength(2);
    expect(rows('Наличные')).toHaveLength(2);
  });
});

describe('Действия управления счётом — только владельцу', () => {
  it('Счёт владельца: в строке «Наличные» есть действия «Переименовать счёт «Наличные»» и «Удалить счёт «Наличные»»', async () => {
    stubFetch(accountsResponse(ALL_ACCOUNTS));
    renderAccountApp();

    await screen.findByText('Наличные');
    const item = row('Наличные');
    expect(
      within(item).getByRole('button', { name: 'Переименовать счёт «Наличные»' }),
    ).toBeInTheDocument();
    expect(
      within(item).getByRole('button', { name: 'Удалить счёт «Наличные»' }),
    ).toBeInTheDocument();
  });

  it('Общий счёт без действий: в строке «Семейный» нет ни переименования, ни удаления', async () => {
    stubFetch(accountsResponse(ALL_ACCOUNTS));
    renderAccountApp();

    await screen.findByText('Семейный');
    const item = row('Семейный');
    expect(
      within(item).queryByRole('button', { name: /^(Переименовать|Удалить) счёт/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /счёт «Семейный»/ })).not.toBeInTheDocument();
    // Действия других строк на месте.
    expect(screen.getAllByRole('button', { name: /^Переименовать счёт/ })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /^Удалить счёт/ })).toHaveLength(2);
  });
});

describe('Состояние загрузки списка счетов', () => {
  it('Ответ ещё не получен: индикатор и «Загружаем счета…»; строк, пустого состояния и кнопки создания нет', () => {
    const fetchMock = stubFetch('hang');
    const { container } = renderAccountApp();

    expect(screen.getByText('Загружаем счета…')).toBeInTheDocument();
    expect(document.querySelector('.ant-spin[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByText('Счетов пока нет.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать счёт' })).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, LIST)).toHaveLength(1);
    expectSectionInvariants(container);
  });

  it('Фоновое обновление: пока второй запрос в полёте, строки остаются, состояния загрузки нет', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS), 'hang');
    const { container } = renderAccountApp();
    await screen.findByText('Карта');

    await returnToApp();
    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toHaveLength(2));

    expect(rowNames()).toEqual(['Наличные', 'Карта']);
    expect(screen.queryByText('Загружаем счета…')).not.toBeInTheDocument();
    expect(document.querySelector('.ant-spin')).not.toBeInTheDocument();
    expect(createButton()).toBeInTheDocument();
    expectSectionInvariants(container);
  });
});

describe('Раздел «Счета» рассчитан на касание', () => {
  // Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
  const stylesUrl = '../app/styles.css';
  const shellCss = (): string => readFile(new URL(stylesUrl, import.meta.url));

  it('Размер целей нажатия: каждое действие строки — accounts-row__action (не менее 44×44 px в CSS), строка — не ниже 44 px', async () => {
    stubFetch(accountsResponse(OWNER_ACCOUNTS));
    renderAccountApp();
    await screen.findByText('Карта');

    const actions = screen.getAllByRole('button', { name: /^(Переименовать|Удалить) счёт/ });
    expect(actions).toHaveLength(4);
    for (const action of actions) {
      expect(action).toHaveClass('accounts-row__action');
      expect(action).toHaveClass('ant-btn-icon-only');
    }

    // Сам размер подтверждается чтением CSS.
    const actionRule = cssRule(shellCss(), '.accounts-row__action');
    expect(actionRule).not.toBe('');
    expect(pixels(actionRule, 'min-width')).toBeGreaterThanOrEqual(44);
    expect(pixels(actionRule, 'min-height')).toBeGreaterThanOrEqual(44);
    const rowRule = cssRule(shellCss(), '.accounts-row');
    expect(rowRule).not.toBe('');
    expect(pixels(rowRule, 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('Длинное имя счёта: 100 символов без пробелов показаны целиком в строке с действиями; имя переносится', async () => {
    const longName = 'Н'.repeat(100);
    stubFetch(accountsResponse([{ ...CASH, name: longName }, CARD]));
    renderAccountApp();
    await screen.findByText('Карта');

    const item = row(longName);
    expect(within(item).getByText(longName)).toHaveClass('accounts-row__name');
    expect(
      within(item).getByRole('button', { name: `Переименовать счёт «${longName}»` }),
    ).toBeInTheDocument();
    expect(
      within(item).getByRole('button', { name: `Удалить счёт «${longName}»` }),
    ).toBeInTheDocument();

    // Блок текста может сжиматься, имя не удерживается в одну строку; фиксированных ширин
    // больше экрана в стилях нет (существующая проверка «Узкий экран» в App.test.tsx).
    const css = shellCss();
    expect(cssRule(css, '.accounts-row__text')).toMatch(/min-width:\s*0/);
    expect(cssRule(css, '.accounts-row__text')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(cssRule(css, '.accounts-row__name')).not.toMatch(/white-space:\s*nowrap/);
    expect(cssRule(css, '.accounts-row__actions')).toMatch(/flex:\s*0 0 auto/);
  });
});

describe('Пустой список счетов', () => {
  it('Нет счетов: «Счетов пока нет.», приглашение создать первый счёт и кнопка «Создать счёт»; строк и ошибки нет', async () => {
    stubFetch(accountsResponse([]));
    const { container } = renderAccountApp();

    expect(await screen.findByText('Счетов пока нет.')).toBeInTheDocument();
    expect(
      screen.getByText('Создайте первый счёт, чтобы начать учёт расходов.'),
    ).toBeInTheDocument();
    expect(createButton()).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expectSectionInvariants(container);
  });
});

describe('Ошибка загрузки списка счетов', () => {
  it.each([
    ['API не запущен', () => emptyResponse(502)],
    ['Сетевой сбой', () => new TypeError('Failed to fetch')],
    ['Внутренняя ошибка сервера', () => jsonResponse({ detail: 'Internal Server Error' }, 500)],
  ])(
    '%s: общее сообщение и «Повторить»; строк и пустого состояния нет, технических строк нет',
    async (_name, outcome) => {
      const fetchMock = stubFetch(outcome());
      const { container } = renderAccountApp();

      expect(await screen.findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
      expect(retryButton()).toBeInTheDocument();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.queryByText('Счетов пока нет.')).not.toBeInTheDocument();
      expect(screen.queryByText(UNEXPECTED_RESPONSE_MESSAGE)).not.toBeInTheDocument();
      expect(createButton()).toBeInTheDocument();
      expect(requestsTo(fetchMock, LIST)).toHaveLength(1);
      // Ни `detail`, ни имени исключения, ни кода состояния на экране нет.
      expect(document.body.textContent).not.toMatch(
        /Failed to fetch|Internal Server Error|Bad Gateway|50[02]/,
      );
      expectSectionInvariants(container);
    },
  );

  it('Ответ не по контракту: 200 с пустым телом — «Не удалось прочитать ответ сервера. Попробуйте позже.» и «Повторить»; приложение не упало', async () => {
    stubFetch(emptyResponse(200));
    const { container } = renderAccountApp();

    expect(await screen.findByRole('alert')).toHaveTextContent(UNEXPECTED_RESPONSE_MESSAGE);
    expect(retryButton()).toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();
    expectSectionInvariants(container);
  });

  it('Неописанный отказ: 404 с JSON — запасное сообщение «Не удалось выполнить запрос. Попробуйте позже.» и «Повторить»; приложение не упало', async () => {
    stubFetch(jsonResponse({ detail: 'Not Found' }, 404));
    const { container } = renderAccountApp();

    expect(await screen.findByRole('alert')).toHaveTextContent(REQUEST_FAILED_MESSAGE);
    expect(retryButton()).toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Not Found|404/);
    expectSectionInvariants(container);
  });

  it('Повтор успешен: после «Повторить» сообщение исчезает и показаны строки счетов', async () => {
    const fetchMock = stubFetch(emptyResponse(502), accountsResponse(OWNER_ACCOUNTS));
    renderAccountApp();
    await screen.findByRole('alert');

    await userEvent.setup().click(retryButton());

    expect(await screen.findByText('Карта')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(rowNames()).toEqual(['Наличные', 'Карта']);
    expect(requestsTo(fetchMock, LIST)).toHaveLength(2);
  });

  it('Повтор успешен: на время повторного запроса кнопка «Повторить» недоступна и без индикатора', async () => {
    const fetchMock = stubFetch(emptyResponse(502), 'hang');
    renderAccountApp();
    await screen.findByRole('alert');

    await userEvent.setup().click(retryButton());

    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toHaveLength(2));
    expect(retryButton()).toBeDisabled();
    expect(retryButton().querySelector('.ant-btn-loading-icon, .ant-spin')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
  });
});

describe('Неудачное обновление списка не скрывает счета', () => {
  it('Обновление не удалось: строки остаются, над ними — общее сообщение и «Повторить»', async () => {
    stubFetch(accountsResponse(OWNER_ACCOUNTS), new TypeError('Failed to fetch'));
    const { container } = renderAccountApp();
    await screen.findByText('Карта');

    await returnToApp();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    expect(within(alert).getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(rowNames()).toEqual(['Наличные', 'Карта']);
    // Уведомление — над списком.
    const list = container.querySelector('ul.accounts-list');
    expect(list).not.toBeNull();
    expect(alert.compareDocumentPosition(list!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('Загружаем счета…')).not.toBeInTheDocument();
    expectSectionInvariants(container);
  });

  it('Повтор обновления: сообщение исчезает, строки соответствуют новому ответу', async () => {
    stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      new TypeError('Failed to fetch'),
      accountsResponse([CARD]),
    );
    renderAccountApp();
    await screen.findByText('Карта');
    await returnToApp();
    await screen.findByRole('alert');

    await userEvent.setup().click(retryButton());

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(rowNames()).toEqual(['Карта']);
  });
});

describe('Список счетов отражает состояние сервера', () => {
  it('После изменения счёта: создание, переименование и удаление подряд — после каждого шага новый GET, и строки совпадают с ответом', async () => {
    const renamedCash = { ...CASH, name: 'Накопления' };
    const fetchMock = stubFetch(
      // Создание «Наличные» при списке из «Карта».
      accountsResponse([CARD]),
      jsonResponse(CASH, 201),
      accountsResponse(OWNER_ACCOUNTS),
      // Переименование «Наличные» → «Накопления».
      jsonResponse(renamedCash, 200),
      accountsResponse([renamedCash, CARD]),
      // Удаление «Накопления».
      emptyResponse(204),
      accountsResponse([CARD]),
    );
    renderAccountApp();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`);

    // Создание.
    await user.click(createButton());
    await user.type(
      within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Название' }),
      'Наличные',
    );
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(rowNames()).toEqual(['Наличные', 'Карта']));
    expect(calls()).toEqual([`GET ${LIST}`, `POST ${LIST}`, `GET ${LIST}`]);

    // Переименование.
    await user.click(screen.getByRole('button', { name: 'Переименовать счёт «Наличные»' }));
    const nameField = within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Название' });
    await user.clear(nameField);
    await user.type(nameField, 'Накопления');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(rowNames()).toEqual(['Накопления', 'Карта']));
    expect(calls()).toEqual([
      `GET ${LIST}`,
      `POST ${LIST}`,
      `GET ${LIST}`,
      `PATCH ${LIST}/${CASH.id}`,
      `GET ${LIST}`,
    ]);

    // Удаление.
    await user.click(screen.getByRole('button', { name: 'Удалить счёт «Накопления»' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(rowNames()).toEqual(['Карта']));
    expect(calls()).toEqual([
      `GET ${LIST}`,
      `POST ${LIST}`,
      `GET ${LIST}`,
      `PATCH ${LIST}/${CASH.id}`,
      `GET ${LIST}`,
      `DELETE ${LIST}/${CASH.id}`,
      `GET ${LIST}`,
    ]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Наличные')).not.toBeInTheDocument();
    expect(screen.queryByText('Накопления')).not.toBeInTheDocument();
  });

  it('Возврат в приложение: отправлен второй GET /api/accounts, на время запроса строки прежние', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS), 'hang');
    renderAccountApp();
    await screen.findByText('Карта');

    await returnToApp();

    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toHaveLength(2));
    expect(fetchMock.mock.calls[1]?.[0]).toBe(LIST);
    expect(authorizationOf(fetchMock.mock.calls[1]?.[1])).toMatch(/^Bearer /);
    expect(rowNames()).toEqual(['Наличные', 'Карта']);
  });
});
