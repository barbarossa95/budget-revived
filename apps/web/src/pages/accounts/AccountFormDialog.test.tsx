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
import type { AccountResponse } from '../../shared/api/generated/model';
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

// Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
const stylesUrl = '../../app/styles.css';
const shellCss = (): string => readFile(new URL(stylesUrl, import.meta.url));

const createButton = () => screen.getByRole('button', { name: 'Создать счёт' });
const dialog = () => screen.getByRole('dialog');
/** Уведомление об ошибке (только одно на странице раздела). */
const alertElement = () => screen.getByRole('alert');
const withinDialog = () => within(dialog());
const nameInput = () => withinDialog().getByRole('textbox', { name: 'Название' });
const submitButton = () => withinDialog().getByRole('button', { name: 'Создать' });
const cancelButton = () => withinDialog().getByRole('button', { name: 'Отмена' });

/** Ввести название (вставкой — так попадают и длинные строки, и эмодзи) и нажать «Создать». */
const submitName = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(nameInput());
  await user.paste(name);
  await user.click(submitButton());
};

/** Окно открыто и ловушка включена (следующим тиком после открытия): программный фокус вне окна возвращается внутрь. */
const expectFocusTrapped = async () => {
  await waitFor(() => {
    createButton().focus();
    expect(dialog().contains(document.activeElement)).toBe(true);
  });
};

/** Запросы списка (GET) — отдельно от POST создания по тому же адресу. */
const listGets = (fetchMock: ReturnType<typeof stubFetch>) =>
  requestsTo(fetchMock, LIST).filter(([, init]) => init?.method === 'GET');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Кнопка «Создать счёт» открывает форму', () => {
  it('Открытие формы: окно «Новый счёт» с пустым полем «Название» и кнопками «Создать» и «Отмена»; фокус внутри, новых запросов нет', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
    renderAccounts();
    await screen.findByText('Карта');

    await userEvent.setup().click(createButton());

    expect(dialog()).toHaveAccessibleName('Новый счёт');
    expect(nameInput()).toHaveValue('');
    expect(submitButton()).toBeInTheDocument();
    expect(cancelButton()).toBeInTheDocument();
    // Фокус переходит внутрь окна (следующим тиком после открытия).
    await waitFor(() => expect(dialog().contains(document.activeElement)).toBe(true));
    // Новых запросов к API нет.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // На странице по-прежнему один заголовок (h1 раздела); вспомогательный текст — русский.
    expect(screen.getAllByRole('heading')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Счета' })).toBeInTheDocument();
    expect(englishAssistiveText(document.body)).toEqual([]);
  });

  it.each([
    ['кнопкой «Отмена»', (user: ReturnType<typeof userEvent.setup>) => user.click(cancelButton())],
    ['клавишей Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
  ])('Отмена: окно закрыто %s без запросов, список не изменился', async (_how, close) => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());
    await user.click(nameInput());
    await user.type(nameInput(), 'Накопления');

    await close(user);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(row('Наличные')).toBeInTheDocument();
    expect(row('Карта')).toBeInTheDocument();
  });
});

describe('Фокус возвращается после закрытия диалога', () => {
  it('Размер кнопок окна: «Отмена», «Создать» и «Повторить» в уведомлении — класс accounts-dialog__button (не ниже 44 px в CSS)', async () => {
    // Сетевой сбой на POST показывает уведомление с «Повторить».
    stubFetch(accountsResponse(OWNER_ACCOUNTS), new TypeError('Failed to fetch'));
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());

    for (const button of [cancelButton(), submitButton()]) {
      expect(button).toHaveClass('accounts-dialog__button');
    }
    await submitName(user, 'Наличные');
    const retry = await withinDialog().findByRole('button', { name: 'Повторить' });
    expect(retry).toHaveClass('accounts-dialog__button');
    expect(retry).toHaveAttribute('type', 'submit');

    const rule = cssRule(shellCss(), '.accounts-dialog__button');
    expect(rule).not.toBe('');
    expect(pixels(rule, 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('Кнопки окна — в ряд и обе растягиваются: правило .accounts-dialog__actions в стилях', () => {
    const css = shellCss();

    expect(cssRule(css, '.accounts-dialog__actions')).toMatch(/display:\s*flex/);
    expect(cssRule(css, '.accounts-dialog__actions > .ant-btn')).toMatch(/flex:\s*1/);
  });

  it.each([
    [
      'кнопкой «Отмена»',
      () => stubFetch(accountsResponse(OWNER_ACCOUNTS)),
      (user: ReturnType<typeof userEvent.setup>) => user.click(cancelButton()),
    ],
    [
      'клавишей Escape',
      () => stubFetch(accountsResponse(OWNER_ACCOUNTS)),
      (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}'),
    ],
    [
      'успешным сохранением',
      () =>
        stubFetch(
          accountsResponse([CARD]),
          jsonResponse(CASH, 201),
          accountsResponse(OWNER_ACCOUNTS),
        ),
      async (user: ReturnType<typeof userEvent.setup>) => {
        await submitName(user, 'Наличные');
        await screen.findByRole('button', { name: 'Удалить счёт «Наличные»' });
      },
    ],
  ])(
    'Закрытие формы: окно закрыто %s — при включённой ловушке фокуса фокус возвращается на «Создать счёт»',
    async (_how, stub, close) => {
      stub();
      const disableFocusTrap = enableFocusTrap();
      try {
        renderAccounts();
        await screen.findByText('Карта');
        const user = userEvent.setup();
        await user.click(createButton());
        await user.click(nameInput());
        // Ловушка действительно работает: фокус вне окна возвращается внутрь.
        await expectFocusTrapped();

        await close(user);

        // Возврат — эффектом после коммита закрытия, поэтому через waitFor.
        await waitFor(() => expect(createButton()).toHaveFocus());
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      } finally {
        disableFocusTrap();
      }
    },
  );
});

describe('Название счёта проверяется в форме', () => {
  it.each([
    ['Пустое название', ''],
    ['Только пробелы', ' \t '],
  ])(
    '%s: «Введите название счёта.» под полем, окно открыто, запросов к API нет',
    async (_name, value) => {
      const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
      renderAccounts();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      await user.click(createButton());

      await submitName(user, value);

      const error = await screen.findByText('Введите название счёта.');
      expect(error).toHaveClass('ant-form-item-explain-error');
      expect(withinDialog().getByText('Введите название счёта.')).toBeInTheDocument();
      expect(dialog()).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['без пробелов по краям', 'а'.repeat(101)],
    ['с пробелами по краям', `  ${'а'.repeat(101)}  `],
  ])(
    'Слишком длинное название (%s): «Название — не длиннее 100 символов.», запросов к API нет',
    async (_name, value) => {
      const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
      renderAccounts();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      await user.click(createButton());

      await submitName(user, value);

      const error = await screen.findByText('Название — не длиннее 100 символов.');
      expect(error).toHaveClass('ant-form-item-explain-error');
      expect(dialog()).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('Граница длины и пробелы по краям: 100 символов с пробелами по краям — ошибки нет, отправлено ровно 100 символов без них', async () => {
    const fetchMock = stubFetch(
      accountsResponse([CARD]),
      jsonResponse(CASH, 201),
      accountsResponse(OWNER_ACCOUNTS),
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());

    await submitName(user, `   ${'а'.repeat(100)}   `);

    await waitFor(() => expect(listGets(fetchMock)).toHaveLength(2));
    expect(screen.queryByText('Название — не длиннее 100 символов.')).not.toBeInTheDocument();
    const [, postInit] = requestsTo(fetchMock, LIST)[1] ?? [];
    expect(postInit?.method).toBe('POST');
    expect(postInit?.body).toBe(JSON.stringify({ name: 'а'.repeat(100) }));
  });

  it('Граница по кодовым точкам: 100 эмодзи — ошибки длины нет, запрос отправлен', async () => {
    const fetchMock = stubFetch(
      accountsResponse([CARD]),
      jsonResponse(CASH, 201),
      accountsResponse(OWNER_ACCOUNTS),
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());

    await submitName(user, '👍'.repeat(100));

    await waitFor(() => expect(listGets(fetchMock)).toHaveLength(2));
    expect(screen.queryByText('Название — не длиннее 100 символов.')).not.toBeInTheDocument();
    const [, postInit] = requestsTo(fetchMock, LIST)[1] ?? [];
    expect(postInit?.body).toBe(JSON.stringify({ name: '👍'.repeat(100) }));
  });
});

describe('Создание счёта из формы', () => {
  it('Успешное создание: POST /api/accounts с телом {"name":"Наличные"}; после 201 окно закрыто, новый GET, строка «Наличные» с «Ваш счёт», фокус на «Создать счёт»', async () => {
    const fetchMock = stubFetch(
      accountsResponse([CARD]),
      jsonResponse(CASH, 201),
      accountsResponse(OWNER_ACCOUNTS),
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());

    await submitName(user, '  Наличные  ');

    expect(
      await screen.findByRole('button', { name: 'Удалить счёт «Наличные»' }),
    ).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([LIST, LIST, LIST]);
    const [, postInit] = fetchMock.mock.calls[1] ?? [];
    expect(postInit?.method).toBe('POST');
    expect(new Headers(postInit?.headers).get('content-type')).toBe('application/json');
    expect(authorizationOf(postInit)).toMatch(/^Bearer /);
    expect(postInit?.body).toBe(JSON.stringify({ name: 'Наличные' }));
    // Окно закрыто; строка нового счёта — с меткой владельца.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(row('Наличные')).toHaveTextContent('Ваш счёт');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(createButton()).toHaveFocus());
  });

  it('Повторный клик во время запроса: один POST, кнопка «Создать» недоступна', async () => {
    const fetchMock = stubFetch(accountsResponse([CARD]), 'hang');
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());
    await user.click(nameInput());
    await user.type(nameInput(), 'Наличные');

    await user.dblClick(submitButton());

    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toHaveLength(2));
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST');
    expect(submitButton()).toBeDisabled();
    // Повторное нажатие по заблокированной кнопке запроса не добавляет.
    await user.click(submitButton());
    expect(requestsTo(fetchMock, LIST)).toHaveLength(2);
    expect(dialog()).toBeInTheDocument();
  });

  it('Повторный клик во время запроса: пока запрос в полёте, кнопка «Создать» показывает занятость индикатором без английской подписи для скринридеров', async () => {
    const fetchMock = stubFetch(accountsResponse([CARD]), 'hang');
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());
    expect(submitButton()).not.toHaveClass('ant-btn-loading');

    await submitName(user, 'Наличные');

    await waitFor(() => expect(requestsTo(fetchMock, LIST)).toHaveLength(2));
    // «Отмена», маска и Escape заблокированы — ход запроса виден на самой кнопке отправки.
    await waitFor(() => expect(submitButton()).toHaveClass('ant-btn-loading'));
    expect(submitButton().querySelector('.anticon-loading')).not.toBeNull();
    expect(submitButton()).toBeDisabled();
    expect(cancelButton()).toBeDisabled();
    // Значок индикатора скрыт от вспомогательных технологий: английских подписей на экране нет.
    expect(englishAssistiveText(document.body)).toEqual([]);
  });

  it('Первый счёт: пустое состояние исчезло, показана строка нового счёта', async () => {
    stubFetch(accountsResponse([]), jsonResponse(CASH, 201), accountsResponse([CASH]));
    renderAccounts();
    await screen.findByText('Счетов пока нет.');
    const user = userEvent.setup();
    await user.click(createButton());

    await submitName(user, 'Наличные');

    expect(await screen.findByRole('listitem')).toHaveTextContent('Наличные');
    expect(screen.queryByText('Счетов пока нет.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Удалить счёт «Наличные»' })).toBeInTheDocument();
  });

  it('Нет оптимистичного изменения: после 201 при висящем обновлении списка новой строки нет, прежние на месте', async () => {
    const fetchMock = stubFetch(accountsResponse([CARD]), jsonResponse(CASH, 201), 'hang');
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());

    await submitName(user, 'Наличные');
    // Окно закрылось (201 получен), обновление списка в полёте.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(listGets(fetchMock)).toHaveLength(2));

    expect(screen.queryByText('Наличные')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(row('Карта')).toBeInTheDocument();
  });
});

describe('Переименование счёта из формы', () => {
  const renameAction = (name: string) =>
    screen.getByRole('button', { name: `Переименовать счёт «${name}»` });
  const saveButton = () => withinDialog().getByRole('button', { name: 'Сохранить' });

  it('Форма с текущим именем: окно «Переименовать счёт», поле равно «Наличные», кнопки «Сохранить» и «Отмена»; новых запросов нет', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
    renderAccounts();
    await screen.findByText('Карта');

    await userEvent.setup().click(renameAction('Наличные'));

    expect(dialog()).toHaveAccessibleName('Переименовать счёт');
    expect(nameInput()).toHaveValue('Наличные');
    expect(saveButton()).toBeInTheDocument();
    expect(cancelButton()).toBeInTheDocument();
    expect(withinDialog().queryByRole('button', { name: 'Создать' })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(englishAssistiveText(document.body)).toEqual([]);
  });

  it('Успешное переименование: PATCH /api/accounts/<id> с телом {"name":"Карта"}; после 200 окно закрыто, новый GET, строка «Карта», прочие строки прежние, фокус на действии той же строки', async () => {
    const renamedCash = { ...CASH, name: 'Карта' };
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      jsonResponse(renamedCash, 200),
      accountsResponse([renamedCash, CARD]),
    );
    renderAccounts();
    await screen.findByText('Карта');
    // Элементы строк до переименования: строка имеет ключ по id, поэтому это те же элементы после.
    const cashRow = row('Наличные');
    const cardRename = renameAction('Карта');
    const trigger = renameAction('Наличные');
    const user = userEvent.setup();
    await user.click(trigger);

    await user.click(nameInput());
    await user.clear(nameInput());
    await user.type(nameInput(), 'Карта');
    await user.click(saveButton());

    // Строка того же счёта (тот же элемент) показывает новое имя.
    await waitFor(() => expect(cashRow).toHaveTextContent('Карта'));
    expect(cashRow).toHaveTextContent('Ваш счёт');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(cardRename).toBeInTheDocument();
    // В списке не появилось второй строки счёта «Наличные»: его имя заменено.
    expect(screen.queryByText('Наличные')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Переименовать счёт «Карта»' })).toHaveLength(2);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const patch = fetchMock.mock.calls[1] ?? [];
    expect(patch[0]).toBe(`${LIST}/${CASH.id}`);
    expect(patch[1]?.method).toBe('PATCH');
    expect(new Headers(patch[1]?.headers).get('content-type')).toBe('application/json');
    expect(authorizationOf(patch[1])).toMatch(/^Bearer /);
    expect(patch[1]?.body).toBe(JSON.stringify({ name: 'Карта' }));
    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
      `GET ${LIST}`,
      `PATCH ${LIST}/${CASH.id}`,
      `GET ${LIST}`,
    ]);
    // Фокус — на том же элементе, что открывал окно (действии той же строки).
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAccessibleName('Переименовать счёт «Карта»');
  });

  it('Отмена переименования: окно закрыто, имя прежнее, запроса на изменение не было, фокус на действии строки', async () => {
    const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS));
    renderAccounts();
    await screen.findByText('Карта');
    const trigger = renameAction('Наличные');
    const user = userEvent.setup();
    await user.click(trigger);
    await user.click(nameInput());
    await user.clear(nameInput());
    await user.type(nameInput(), 'Накопления');

    await user.click(cancelButton());

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(row('Наличные')).toBeInTheDocument();
    expect(screen.queryByText('Накопления')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /^Переименовать счёт/ })).toHaveLength(2);
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe('Сбой связи при изменении счетов', () => {
  /** Поток «действие → окно → запрос»: создание или переименование счёта «Наличные». */
  const flows = [
    {
      name: 'создании',
      open: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(createButton());
      },
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.type(nameInput(), 'Наличные');
      },
      submit: () => submitButton(),
      submitName: 'Создать',
      request: `POST ${LIST}`,
      body: JSON.stringify({ name: 'Наличные' }),
    },
    {
      name: 'переименовании',
      open: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole('button', { name: 'Переименовать счёт «Наличные»' }));
      },
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.clear(nameInput());
        await user.type(nameInput(), 'Накопления');
      },
      submit: () => withinDialog().getByRole('button', { name: 'Сохранить' }),
      submitName: 'Сохранить',
      request: `PATCH ${LIST}/${CASH.id}`,
      body: JSON.stringify({ name: 'Накопления' }),
    },
  ] as const;

  const retryButton = () => within(alertElement()).getByRole('button', { name: 'Повторить' });

  it.each(flows)(
    'Нет связи при $name: сетевой сбой и 502 без тела — окно остаётся с введённым названием, общее сообщение и «Повторить»; список прежний',
    async (flow) => {
      for (const outcome of [new TypeError('Failed to fetch'), emptyResponse(502)]) {
        const fetchMock = stubFetch(accountsResponse(OWNER_ACCOUNTS), outcome);
        const view = renderAccounts();
        await screen.findByText('Карта');
        const user = userEvent.setup();
        await flow.open(user);
        await flow.fill(user);

        await user.click(flow.submit());

        expect(await screen.findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
        expect(
          within(alertElement()).queryByRole('button', { name: 'Повторить' }),
        ).toBeInTheDocument();
        expect(nameInput()).toHaveValue(flow.name === 'создании' ? 'Наличные' : 'Накопления');
        expect(flow.submit()).toBeEnabled();
        expect(dialog()).toBeInTheDocument();
        expect(screen.getAllByRole('listitem')).toHaveLength(2);
        expect(row('Наличные')).toBeInTheDocument();
        // Один запрос на изменение, новых запросов списка нет.
        expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
          `GET ${LIST}`,
          flow.request,
        ]);
        expect(document.body.textContent).not.toMatch(/Failed to fetch|Bad Gateway|502/);
        // При открытом окне вспомогательный текст — русский, заголовок один.
        expect(englishAssistiveText(document.body)).toEqual([]);
        expect(screen.getAllByRole('heading')).toHaveLength(1);
        view.unmount();
      }
    },
  );

  it.each(flows)(
    'Повтор в полёте ($name): после «Повторить» уведомление и кнопка убраны, отправляющая кнопка недоступна, ровно один новый запрос — и два вызова в одном тике не дают второго',
    async (flow) => {
      const fetchMock = stubFetch(
        accountsResponse(OWNER_ACCOUNTS),
        new TypeError('Failed to fetch'),
        'hang',
      );
      renderAccounts();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      await flow.open(user);
      await flow.fill(user);
      await user.click(flow.submit());
      await screen.findByRole('alert');

      // Два нажатия до повторного рендера: оба обработчика видят замыкание одного рендера.
      const retry = retryButton();
      act(() => {
        retry.click();
        retry.click();
      });

      await waitFor(() =>
        expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET')).toHaveLength(2),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
      expect(flow.submit()).toBeDisabled();
      expect(dialog()).toBeInTheDocument();
      // Повтор — тот же запрос с тем же телом.
      const [, repeated] = fetchMock.mock.calls[2] ?? [];
      expect(`${repeated?.method} ${fetchMock.mock.calls[2]?.[0]}`).toBe(flow.request);
      expect(repeated?.body).toBe(flow.body);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it.each(flows)(
    'Повтор успешен ($name): «Повторить» отправляет второй запрос с тем же телом, после успеха окно закрыто, уведомления нет, список обновлён',
    async (flow) => {
      const renamedCash = { ...CASH, name: 'Накопления' };
      const fetchMock = stubFetch(
        accountsResponse(OWNER_ACCOUNTS),
        new TypeError('Failed to fetch'),
        flow.name === 'создании' ? jsonResponse(CASH, 201) : jsonResponse(renamedCash, 200),
        accountsResponse(flow.name === 'создании' ? OWNER_ACCOUNTS : [renamedCash, CARD]),
      );
      renderAccounts();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      await flow.open(user);
      await flow.fill(user);
      await user.click(flow.submit());
      await screen.findByRole('alert');

      await user.click(retryButton());

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getAllByRole('listitem')).toHaveLength(2);
      if (flow.name === 'создании') expect(row('Наличные')).toBeInTheDocument();
      else {
        expect(row('Накопления')).toBeInTheDocument();
        expect(screen.queryByText('Наличные')).not.toBeInTheDocument();
      }
      const changes = fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET');
      expect(changes).toHaveLength(2);
      expect(changes[1]?.[1]?.body).toBe(flow.body);
      expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
        `GET ${LIST}`,
        flow.request,
        flow.request,
        `GET ${LIST}`,
      ]);
    },
  );
});

describe('Сервер отклонил название счёта', () => {
  const flows: Array<{
    name: 'создании' | 'переименовании';
    list: AccountResponse[];
    fill: string;
    submitName: string;
  }> = [
    { name: 'создании', list: [CARD], fill: 'Наличные', submitName: 'Создать' },
    { name: 'переименовании', list: OWNER_ACCOUNTS, fill: 'Накопления', submitName: 'Сохранить' },
  ];

  it.each(flows)(
    'Ответ 422 при сохранении ($name): «Проверьте название счёта.», без «Повторить»; название сохранено, кнопка отправки доступна, список прежний; повторная отправка убирает уведомление',
    async (flow) => {
      const fetchMock = stubFetch(
        accountsResponse(flow.list),
        jsonResponse(
          { detail: [{ loc: ['body', 'name'], msg: 'String should have at most 100 characters' }] },
          422,
        ),
        'hang',
      );
      renderAccounts();
      await screen.findByText('Карта');
      const user = userEvent.setup();
      if (flow.name === 'создании') await user.click(createButton());
      else await user.click(screen.getByRole('button', { name: 'Переименовать счёт «Наличные»' }));
      if (flow.name === 'переименовании') await user.clear(nameInput());
      await user.type(nameInput(), flow.fill);
      const submit = () => withinDialog().getByRole('button', { name: flow.submitName });

      await user.click(submit());

      expect(await screen.findByRole('alert')).toHaveTextContent('Проверьте название счёта.');
      expect(
        within(alertElement()).queryByRole('button', { name: 'Повторить' }),
      ).not.toBeInTheDocument();
      expect(nameInput()).toHaveValue(flow.fill);
      expect(submit()).toBeEnabled();
      expect(dialog()).toBeInTheDocument();
      expect(screen.getAllByRole('listitem')).toHaveLength(flow.list.length);
      // Ни `detail`, ни кода состояния на экране нет.
      expect(document.body.textContent).not.toMatch(/should have|422/);
      // Новый запрос — только после нового нажатия кнопки отправки.
      expect(fetchMock).toHaveBeenCalledTimes(2);

      await user.click(submit());

      // Уведомление убрано в начале повторной отправки, пока запрос в полёте.
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
      expect(submit()).toBeDisabled();
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET')).toHaveLength(2);
    },
  );
});

describe('Счёт стал недоступен', () => {
  it('Счёт удалён или доступ отозван (переименование): 404 — «Этот счёт больше недоступен.», «Сохранить» недоступна, «Отмена» доступна; новый GET, строки счёта нет; закрытие возвращает фокус на «Создать счёт» — в том числе до ответа обновления списка', async () => {
    const fetchMock = stubFetch(
      accountsResponse(OWNER_ACCOUNTS),
      jsonResponse({ detail: 'Not Found' }, 404),
    );
    // Обновление списка после 404 висит, пока его ответ не отпущен вручную.
    let releaseRefetch: (response: Response) => void = () => {};
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseRefetch = resolve;
        }),
    );
    renderAccounts();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Переименовать счёт «Наличные»' }));
    await user.clear(nameInput());
    await user.type(nameInput(), 'Накопления');

    await user.click(withinDialog().getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Этот счёт больше недоступен.');
    expect(withinDialog().getByRole('button', { name: 'Сохранить' })).toBeDisabled();
    expect(cancelButton()).toBeEnabled();
    expect(
      within(alertElement()).queryByRole('button', { name: 'Повторить' }),
    ).not.toBeInTheDocument();
    expect(dialog()).toBeInTheDocument();
    expect(englishAssistiveText(document.body)).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Not Found|404/);
    // Список запрошен заново, но ответ ещё не получен — строка счёта пока на месте.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(row('Наличные')).toBeInTheDocument();

    // «Отмена» нажата до ответа обновления: фокус — сразу на «Создать счёт», а не на действие
    // строки, которое исчезнет вместе с ней (фокус потерялся бы).
    await user.click(cancelButton());

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(row('Наличные')).toBeInTheDocument();
    await waitFor(() => expect(createButton()).toHaveFocus());

    // Ответ обновления списка: строки счёта нет, фокус остаётся на «Создать счёт».
    await act(async () => {
      releaseRefetch(accountsResponse([CARD]));
    });
    await waitFor(() => expect(screen.queryByText('Наличные')).not.toBeInTheDocument());
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(createButton()).toHaveFocus();
    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
      `GET ${LIST}`,
      `PATCH ${LIST}/${CASH.id}`,
      `GET ${LIST}`,
    ]);
  });
});

describe('Ответ 401 в разделе «Счета» обрабатывает поток входа', () => {
  it('Сессия истекла при сохранении счёта: 401 на POST — токен удалён, окно раздела и его уведомления исчезли, показан экран входа', async () => {
    stubFetch(accountsResponse([CARD]), unauthorized());
    renderAccountApp();
    await screen.findByText('Карта');
    const user = userEvent.setup();
    await user.click(createButton());

    await submitName(user, 'Наличные');

    expect(await screen.findAllByText('Откройте приложение в Telegram')).not.toHaveLength(0);
    expect(window.localStorage.getItem('budgen.access_token')).toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
  });
});
