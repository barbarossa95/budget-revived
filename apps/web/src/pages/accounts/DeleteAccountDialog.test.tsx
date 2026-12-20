import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import {
  CASH,
  CARD,
  OWNER_ACCOUNTS,
  accountsResponse,
  enableFocusTrap,
  renderAccountApp,
  renderAccounts,
  row,
} from '../../test/accounts';
import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { englishAssistiveText } from '../../test/a11y';
import { cssRule, pixels, readFile } from '../../test/css';
import {
  authorizationOf,
  emptyResponse,
  jsonResponse,
  requestsTo,
  stubFetch,
  unauthorized,
} from '../../test/auth';

const LIST = '/api/accounts';
const CASH_URL = `${LIST}/${CASH.id}`;

// Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
const stylesUrl = '../../app/styles.css';
const shellCss = (): string => readFile(new URL(stylesUrl, import.meta.url));

const createButton = () => screen.getByRole('button', { name: 'Создать счёт' });
const deleteAction = (name: string) =>
  screen.getByRole('button', { name: `Удалить счёт «${name}»` });
const dialog = () => screen.getByRole('dialog');
const withinDialog = () => within(dialog());
const deleteButton = () => withinDialog().getByRole('button', { name: 'Удалить' });
const cancelButton = () => withinDialog().getByRole('button', { name: 'Отмена' });
const modalWrap = () => document.querySelector('.ant-modal-wrap') as HTMLElement | null;

/** Запросы на изменение (всё, кроме GET списка). */
const changes = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET');

const openDelete = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(deleteAction('Наличные'));
  await screen.findByText('Удалить счёт «Наличные»? Это действие необратимо.');
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Подтверждение удаления счёта', () => {
  it('Открытие подтверждения: текст «Удалить счёт «Наличные»? Это действие необратимо.», кнопки «Удалить» и «Отмена»; запросов на изменение нет, фокус внутри', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();

    await openDelete(user);

    expect(dialog()).toHaveAccessibleName('Удалить счёт');
    expect(
      withinDialog().getByText('Удалить счёт «Наличные»? Это действие необратимо.'),
    ).toBeInTheDocument();
    expect(deleteButton()).toBeInTheDocument();
    expect(cancelButton()).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(dialog().contains(document.activeElement)).toBe(true));
    expect(englishAssistiveText(document.body)).toEqual([]);
    expect(screen.getAllByRole('heading')).toHaveLength(1);
  });

  it.each([
    ['кнопкой «Отмена»', (user: ReturnType<typeof userEvent.setup>) => user.click(cancelButton())],
    ['клавишей Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    [
      'касанием затемнения',
      async (user: ReturnType<typeof userEvent.setup>) => {
        expect(modalWrap()).not.toBeNull();
        await user.click(modalWrap()!);
      },
    ],
  ])(
    'Отмена удаления (%s): окно закрыто, счёт остался, запроса не было, фокус — на действии строки',
    async (_how, close) => {
      const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
      renderAccounts();
      await screen.findByText('Карта');
      const trigger = deleteAction('Наличные');
      const user = userEvent.setup();
      await openDelete(user);

      await close(user);

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(row('Наличные')).toBeInTheDocument();
      expect(screen.getAllByRole('listitem')).toHaveLength(2);
      await waitFor(() => expect(trigger).toHaveFocus());
    },
  );
});

describe('Удаление счёта из интерфейса', () => {
  it('Успешное удаление: DELETE /api/accounts/<id>; после 204 окно закрыто, новый GET, строки «Наличные» нет, прочие на месте', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      emptyResponse(204),
      accountsResponse([CARD]),
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openDelete(user);

    await user.click(deleteButton());

    expect(await screen.findByRole('button', { name: 'Удалить счёт «Карта»' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Наличные')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(row('Карта')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      `GET ${LIST}`,
      `DELETE ${CASH_URL}`,
      `GET ${LIST}`,
    ]);
    const [, deleteInit] = fetchMock.mock.calls[1] ?? [];
    expect(authorizationOf(deleteInit)).toMatch(/^Bearer /);
  });

  it('Последний счёт: после удаления единственного счёта показано пустое состояние «Счетов пока нет.»', async () => {
    stubFetch(accountsResponse([CASH]), emptyResponse(204), accountsResponse([]));
    renderAccounts();
    await screen.findByText('Наличные');
    const user = userEvent.setup();
    await openDelete(user);

    await user.click(deleteButton());

    expect(await screen.findByText('Счетов пока нет.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('Повторный клик во время запроса: один DELETE, обе кнопки недоступны, Escape и клик по затемнению окно не закрывают', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS), 'hang');
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openDelete(user);

    await user.dblClick(deleteButton());

    await waitFor(() => expect(changes(fetchMock)).toHaveLength(1));
    expect(fetchMock.mock.calls[1]?.[0]).toBe(CASH_URL);
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('DELETE');
    expect(deleteButton()).toBeDisabled();
    expect(cancelButton()).toBeDisabled();

    await user.keyboard('{Escape}');
    expect(dialog()).toBeInTheDocument();
    expect(modalWrap()).not.toBeNull();
    await user.click(modalWrap()!);
    expect(dialog()).toBeInTheDocument();
    // Повторное нажатие по заблокированной кнопке запроса не добавляет.
    await user.click(deleteButton());
    expect(changes(fetchMock)).toHaveLength(1);
    expect(row('Наличные')).toBeInTheDocument();
  });
});

describe('Фокус возвращается после закрытия диалога', () => {
  it('После удаления: при включённой ловушке фокуса после успешного удаления фокус — на «Создать счёт»', async () => {
    stubFetch(accountsResponse(OWNER_ACCOUNTS), emptyResponse(204), accountsResponse([CARD]));
    const disableFocusTrap = enableFocusTrap();
    try {
      renderAccounts();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      await openDelete(user);
      // Ловушка работает: фокус вне окна возвращается внутрь.
      await waitFor(() => {
        createButton().focus();
        expect(dialog().contains(document.activeElement)).toBe(true);
      });

      await user.click(deleteButton());

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(createButton()).toHaveFocus());
      expect(screen.queryByText('Наличные')).not.toBeInTheDocument();
    } finally {
      disableFocusTrap();
    }
  });

  it('Размер кнопок окна: «Отмена», «Удалить» и «Повторить» в уведомлении — класс accounts-dialog__button (не ниже 44 px в CSS)', async () => {
    // Сетевой сбой на DELETE показывает уведомление с «Повторить».
    stubFetch(accountsResponse(OWNER_ACCOUNTS), new TypeError('Failed to fetch'));
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openDelete(user);

    for (const button of [cancelButton(), deleteButton()]) {
      expect(button).toHaveClass('accounts-dialog__button');
    }
    expect(deleteButton()).toHaveClass('ant-btn-dangerous');

    await user.click(deleteButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    expect(within(alert).getByRole('button', { name: 'Повторить' })).toHaveClass(
      'accounts-dialog__button',
    );

    const rule = cssRule(shellCss(), '.accounts-dialog__button');
    expect(rule).not.toBe('');
    expect(pixels(rule, 'min-height')).toBeGreaterThanOrEqual(44);
  });
});

describe('Сбой связи при изменении счетов', () => {
  const alert = () => screen.getByRole('alert');

  it.each([
    [
      'ответ 500 с телом Internal Server Error',
      () => jsonResponse({ detail: 'Internal Server Error' }, 500),
    ],
    ['сетевой сбой', () => new TypeError('Failed to fetch')],
  ])(
    'Нет связи при удалении (%s): окно остаётся открытым с общим сообщением и «Повторить», строка счёта осталась, «Удалить» доступна',
    async (_name, outcome) => {
      const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS), outcome());
      renderAccounts();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      await openDelete(user);

      await user.click(deleteButton());

      expect(await screen.findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
      expect(within(alert()).getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
      expect(dialog()).toBeInTheDocument();
      expect(deleteButton()).toBeEnabled();
      expect(cancelButton()).toBeEnabled();
      expect(row('Наличные')).toBeInTheDocument();
      expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
        `GET ${LIST}`,
        `DELETE ${CASH_URL}`,
      ]);
      // Ни `detail`, ни имени исключения на экране нет; вспомогательный текст — русский.
      expect(document.body.textContent).not.toMatch(/Internal Server Error|Failed to fetch|500/);
      expect(englishAssistiveText(document.body)).toEqual([]);
      expect(screen.getAllByRole('heading')).toHaveLength(1);
    },
  );

  it('Повтор в полёте (удаление): после «Повторить» уведомление и кнопка убраны, обе кнопки недоступны, ровно один новый DELETE — и два вызова в одном тике не дают второго', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      new TypeError('Failed to fetch'),
      'hang',
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openDelete(user);
    await user.click(deleteButton());
    await screen.findByRole('alert');

    // Два нажатия до повторного рендера: оба обработчика видят замыкание одного рендера.
    const retry = within(alert()).getByRole('button', { name: 'Повторить' });
    act(() => {
      retry.click();
      retry.click();
    });

    await waitFor(() => expect(changes(fetchMock)).toHaveLength(2));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    expect(deleteButton()).toBeDisabled();
    expect(cancelButton()).toBeDisabled();
    expect(dialog()).toBeInTheDocument();
    // Повтор — тот же запрос тому же адресу.
    expect(changes(fetchMock).map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      `DELETE ${CASH_URL}`,
      `DELETE ${CASH_URL}`,
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('Повтор успешен (удаление): «Повторить» отправляет второй DELETE /api/accounts/<id>, после 204 окно закрыто, список обновлён', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      new TypeError('Failed to fetch'),
      emptyResponse(204),
      accountsResponse([CARD]),
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openDelete(user);
    await user.click(deleteButton());
    await screen.findByRole('alert');

    await user.click(within(alert()).getByRole('button', { name: 'Повторить' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Наличные')).not.toBeInTheDocument();
    expect(row('Карта')).toBeInTheDocument();
    expect(requestsTo(fetchMock, CASH_URL)).toHaveLength(2);
    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      `GET ${LIST}`,
      `DELETE ${CASH_URL}`,
      `DELETE ${CASH_URL}`,
      `GET ${LIST}`,
    ]);
  });
});

describe('Счёт стал недоступен', () => {
  it('Счёт удалён или доступ отозван (удаление): 404 — «Этот счёт больше недоступен.», «Удалить» недоступна, «Отмена» доступна; новый GET, строки нет; закрытие возвращает фокус на «Создать счёт»', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      jsonResponse({ detail: 'Not Found' }, 404),
      accountsResponse([CARD]),
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openDelete(user);

    await user.click(deleteButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('Этот счёт больше недоступен.');
    expect(deleteButton()).toBeDisabled();
    expect(cancelButton()).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    expect(dialog()).toBeInTheDocument();
    expect(englishAssistiveText(document.body)).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Not Found|404/);
    // Список запрошен заново — после его ответа строки счёта нет.
    await waitFor(() => expect(screen.queryByText('Наличные')).not.toBeInTheDocument());
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      `GET ${LIST}`,
      `DELETE ${CASH_URL}`,
      `GET ${LIST}`,
    ]);

    await user.click(cancelButton());

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(createButton()).toHaveFocus());
  });
});

describe('Ответ 401 в разделе «Счета» обрабатывает поток входа', () => {
  it('Сессия истекла при сохранении счёта: удаление — 401 на DELETE: токен удалён, показан экран входа, уведомления раздела нет', async () => {
    stubFetch(accountsResponse(OWNER_ACCOUNTS), unauthorized());
    renderAccountApp();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await openDelete(user);

    await user.click(deleteButton());

    expect(await screen.findAllByText('Откройте приложение в Telegram')).not.toHaveLength(0);
    expect(window.localStorage.getItem('budgen.access_token')).toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
  });
});
