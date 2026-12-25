import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';

import { App } from '../../app/App';
import { TELEGRAM_REQUIRED_HEADING } from '../../app/auth/messages';
import { SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import type {
  OperationCreateRequest,
  OperationListResponse,
  OperationResponse,
  OperationUpdateRequest,
} from '../../shared/api/generated/model';
import { CASH, accountsResponse, enableFocusTrap } from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import {
  authorizationOf,
  emptyResponse,
  jsonResponse,
  requestsTo,
  unauthorized,
} from '../../test/auth';
import { cssRule, pixels, readFile } from '../../test/css';
import {
  BALANCES_PATH,
  CANDIDATES,
  GROCERIES,
  OPERATIONS_PATH,
  PLANNED,
  PURCHASED,
  TV,
  balancesResponse,
  operationsResponse,
  renderAccountScreen,
} from '../../test/operations';
import { renderApp } from '../../test/render';
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  CANCEL_BUTTON,
  DELETE_BUTTON,
  RETRY_LABEL,
} from '../accounts/messages';
import {
  ADD_BUTTON,
  ADD_OPERATION_ACTION,
  AMOUNT_INVALID_MESSAGE,
  AMOUNT_LABEL,
  AMOUNT_ZERO_MESSAGE,
  BACK_TO_ACCOUNTS,
  BALANCE_LABEL,
  CREATE_DIALOG_TITLE,
  DATE_LABEL,
  DATE_REQUIRED_MESSAGE,
  DELETE_DIALOG_TITLE,
  DELETE_OPERATION_ACTION,
  DELETE_OPERATION_CONFIRMATION,
  DESCRIPTION_LABEL,
  EDIT_DIALOG_TITLE,
  EMPTY_MESSAGES,
  EXPENSE_LABEL,
  GROUP_DATE_REQUIRED_MESSAGE,
  GROUP_FIELD_LABEL,
  INCOME_LABEL,
  OPEN_OPERATION_PREFIX,
  OPERATION_REJECTED_MESSAGE,
  OPERATION_UNAVAILABLE_MESSAGE,
  PROJECTED_LABEL,
  SAVE_BUTTON,
} from './messages';
import { formatMoney, signedAmount } from './money';
import { groupLabel, isOperationGroup, transitionLabel } from './operationGroups';

// Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
const stylesUrl = '../../app/styles.css';
const shellCss = (): string => readFile(new URL(stylesUrl, import.meta.url));

/*
 * Ожидаемые суммы и итоги собираются из `money.ts` (`formatMoney`, `signedAmount`), а не
 * набираются буквально: неразрывный пробел и типографский минус в исходнике неразличимы для глаза.
 * Тела запросов — буквальными строками: порядок полей тела (сумма, тип, группа, описание, дата)
 * закрепляет контракт, а кириллица в JSON не экранируется.
 */

/** «Сегодня» теста: окно создания открывается с этой датой. */
const TODAY = '2026-12-20';

const LIST = '/api/accounts';
const CASH_PATH = `/accounts/${CASH.id}`;
const OPERATIONS = OPERATIONS_PATH(CASH.id);
const BALANCES = BALANCES_PATH(CASH.id);
const PURCHASED_TAB = `${OPERATIONS}?group=purchased`;
const CANDIDATE_TAB = `${OPERATIONS}?group=candidate`;

/**
 * Состояние сервера теста: списки групп, итоги и обработчики запросов создания, изменения
 * и удаления. Обработчик сам записывает изменение в списки — ответ заглушки и есть состояние
 * сервера.
 */
interface Server {
  lists: Record<OperationResponse['group'], OperationListResponse>;
  balances: () => Response;
  /** Счётчик идентификаторов созданных операций. */
  created: number;
  create: (request: OperationCreateRequest) => Promise<Response>;
  update: (request: OperationUpdateRequest, operationId: string) => Promise<Response>;
  remove: (operationId: string) => Promise<Response>;
}

/** Сервер с фикстурами списков и итогов по умолчанию; создание, изменение и удаление выполняются сразу. */
const createServer = (): Server => {
  const server: Server = {
    lists: { purchased: [...PURCHASED], planned: [...PLANNED], candidate: [...CANDIDATES] },
    balances: () => balancesResponse(),
    created: 0,
    create: () => Promise.reject(new Error('Не задан обработчик создания')),
    update: () => Promise.reject(new Error('Не задан обработчик изменения')),
    remove: () => Promise.reject(new Error('Не задан обработчик удаления')),
  };
  server.create = (request) => Promise.resolve(commitCreate(server, request));
  server.update = (request, operationId) =>
    Promise.resolve(commitUpdate(server, request, operationId));
  server.remove = (operationId) => Promise.resolve(commitRemove(server, operationId));
  return server;
};

/** Сервер записывает созданную операцию в начало списка её группы и отвечает 201. */
const commitCreate = (server: Server, request: OperationCreateRequest): Response => {
  server.created += 1;
  const operation: OperationResponse = {
    id: `created-${server.created}`,
    amount: request.amount,
    type: request.type,
    description: request.description ?? null,
    date: request.date ?? null,
    group: request.group,
    created_at: `${TODAY}T12:00:00Z`,
  };
  server.lists[operation.group] = [operation, ...server.lists[operation.group]];
  return jsonResponse(operation, 201);
};

/** Группа, в списке которой лежит операция. */
const groupOf = (server: Server, operationId: string): OperationResponse['group'] => {
  const group = (Object.keys(server.lists) as OperationResponse['group'][]).find((key) =>
    server.lists[key].some(({ id }) => id === operationId),
  );
  if (group === undefined) throw new Error(`Нет операции «${operationId}»`);
  return group;
};

/** Сервер применяет тело изменения (все пять полей), переносит операцию в список новой группы и отвечает 200. */
const commitUpdate = (
  server: Server,
  request: OperationUpdateRequest,
  operationId: string,
): Response => {
  const from = groupOf(server, operationId);
  const previous = server.lists[from].find(({ id }) => id === operationId);
  if (previous === undefined) throw new Error(`Нет операции «${operationId}»`);
  const updated: OperationResponse = {
    ...previous,
    amount: request.amount ?? previous.amount,
    type: request.type ?? previous.type,
    description: request.description ?? null,
    date: request.date ?? null,
    group: request.group ?? previous.group,
  };
  const rest = server.lists[from].filter(({ id }) => id !== operationId);
  if (updated.group === from) {
    server.lists[from] = server.lists[from].map((item) =>
      item.id === operationId ? updated : item,
    );
  } else {
    server.lists[from] = rest;
    server.lists[updated.group] = [updated, ...server.lists[updated.group]];
  }
  return jsonResponse(updated, 200);
};

/** Сервер удаляет операцию из списка её группы и отвечает 204 без тела. */
const commitRemove = (server: Server, operationId: string): Response => {
  const group = groupOf(server, operationId);
  server.lists[group] = server.lists[group].filter(({ id }) => id !== operationId);
  return emptyResponse(204);
};

/**
 * Заглушка сети по адресу запроса (экран шлёт три запроса при монтировании, поэтому очередь
 * не подходит): список счетов, итоги и списки операций счёта «Наличные» — из состояния сервера,
 * создание, изменение и удаление — обработчиками сервера; прочие адреса — сетевой сбой.
 */
const stubNetwork = (server: Server) => {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    const path = String(url);
    if (path === LIST) return Promise.resolve(accountsResponse([CASH]));
    if (path === BALANCES) return Promise.resolve(server.balances());
    if (path === OPERATIONS && init?.method === 'POST') {
      return Promise.resolve(
        server.create(JSON.parse(String(init?.body)) as OperationCreateRequest),
      );
    }
    if (path.startsWith('/api/operations/')) {
      const operationId = path.slice('/api/operations/'.length);
      return init?.method === 'DELETE'
        ? server.remove(operationId)
        : Promise.resolve(
            server.update(JSON.parse(String(init?.body)) as OperationUpdateRequest, operationId),
          );
    }
    const group = path.startsWith(`${OPERATIONS}?`)
      ? path.slice(`${OPERATIONS}?group=`.length)
      : null;
    if (isOperationGroup(group)) return Promise.resolve(operationsResponse(server.lists[group]));
    return Promise.reject(new TypeError('Failed to fetch'));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

/** Показывает текущий адрес тестового роутера — путь вместе с параметром группы. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname + location.search}</output>;
}

/** Настоящее приложение на экране счёта «Наличные» с сессией и щупом адреса. */
const renderScreen = () =>
  renderApp(
    <>
      <App />
      <LocationProbe />
    </>,
    { initialEntries: [CASH_PATH], signedIn: true },
  );

const currentAddress = () => screen.getByRole('status', { name: 'Текущий адрес' }).textContent;

const dialog = () => screen.getByRole('dialog');
const withinDialog = () => within(dialog());
const addButton = () => screen.getByRole('button', { name: ADD_OPERATION_ACTION });
const amountInput = () => withinDialog().getByRole('textbox', { name: AMOUNT_LABEL });
const descriptionInput = () => withinDialog().getByRole('textbox', { name: DESCRIPTION_LABEL });
/** Поле даты — нативное `<input type="date">`: jsdom очищает посимвольный ввод, поэтому значение ставится одним событием изменения. */
const dateInput = () => withinDialog().getByLabelText(DATE_LABEL);
const groupSelect = () => withinDialog().getByRole('combobox', { name: GROUP_FIELD_LABEL });
const submitButton = () =>
  withinDialog().getByRole('button', { name: new RegExp(`^(${ADD_BUTTON}|${SAVE_BUTTON})$`) });
const cancelButton = () => withinDialog().getByRole('button', { name: CANCEL_BUTTON });
/** Текстовая опасная кнопка вида изменения — открывает подтверждение удаления. */
const deleteAction = () => withinDialog().getByRole('button', { name: DELETE_OPERATION_ACTION });
/** «Удалить» в подтверждении удаления. */
const deleteButton = () => withinDialog().getByRole('button', { name: DELETE_BUTTON });
/** «Повторить» в уведомлении окна — только для сбоя, который устраняется повтором. */
const retryButton = () => withinDialog().getByRole('button', { name: RETRY_LABEL });

/** Сообщения сработавших правил под полем с данной подписью — в порядке показа. */
const messagesUnder = (label: string): string[] => {
  const item = withinDialog().getByLabelText(label).closest('.ant-form-item');
  if (item === null) throw new Error(`Нет поля «${label}»`);
  return [...item.querySelectorAll('.ant-form-item-explain-error')].map(
    (message) => message.textContent ?? '',
  );
};

const tab = (name: string) =>
  within(screen.getByRole('tablist', { name: 'Группы операций' })).getByRole('tab', { name });

const panel = (name: string) => screen.getByRole('tabpanel', { name });

/** Цифра под подписью итога («Баланс», «Прогноз»). */
const valueUnder = (label: string): string => {
  const value = screen
    .getByText(label)
    .closest('.account-balance')
    ?.querySelector('.account-balance__value');
  if (value === null || value === undefined) {
    throw new Error(`Нет цифры под подписью «${label}»`);
  }
  return value.textContent ?? '';
};

/** Строка операции с данным описанием. */
const rowOf = (description: string): HTMLElement => {
  const row = screen
    .getByText(description, { selector: '.operation-row__description' })
    .closest('li');
  if (row === null) throw new Error(`Нет строки «${description}»`);
  return row;
};

/** Кнопка изменения в строке с данным описанием — доступное имя начинается с «Изменить операцию.». */
const openRow = (description: string): HTMLElement =>
  within(rowOf(description)).getByRole('button', {
    name: new RegExp(`^${OPEN_OPERATION_PREFIX.trim()}`),
  });

/** Сумма со знаком в строке. */
const amountOf = (row: HTMLElement): string | undefined =>
  row.querySelector('.operation-row__amount')?.textContent;

/** Поставить или очистить поле даты одним событием изменения. */
const setDate = (value: string): void => {
  fireEvent.change(dateInput(), { target: { value } });
};

describe('Окно операции на экране счёта', () => {
  it('Создание операции: «Добавить операцию» открывает «Новую операцию» с расходом, сегодняшней датой и группой активной вкладки без запросов; «Отмена» закрывает без запросов; «abc» и «0,00» — сообщения под «Сумма»; «Запланировано» с очищенной датой — ровно одно сообщение под «Дата»; «Добавить» дважды — один POST с телом {amount, type, group, description, date}; после 201 окно закрыто, списки и итоги запрошены заново, строка в «Куплено»; кандидат без даты уходит с "date": null и открывает вкладку «Кандидат», итоги прежние', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T12:00:00`) });
    try {
      const server = createServer();
      const fetchMock = stubNetwork(server);
      const user = userEvent.setup();
      renderScreen();
      expect(await screen.findByText('Продукты')).toBeInTheDocument();
      // Экран счёта смонтирован: список счетов, итоги и список активной вкладки запрошены.
      const mountedRequests = fetchMock.mock.calls.length;

      // Открытие: расход выбран, дата — сегодня, группа — активная вкладка; запросов нет.
      await user.click(addButton());
      expect(dialog()).toHaveAccessibleName(CREATE_DIALOG_TITLE);
      expect(withinDialog().getByRole('radio', { name: EXPENSE_LABEL })).toBeChecked();
      expect(withinDialog().getByRole('radio', { name: INCOME_LABEL })).not.toBeChecked();
      expect(dateInput()).toHaveValue(TODAY);
      expect(groupSelect()).toHaveValue('purchased');
      expect(groupSelect()).toHaveDisplayValue(groupLabel('purchased'));
      expect(withinDialog().getByRole('button', { name: ADD_BUTTON })).toBeInTheDocument();
      expect(cancelButton()).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(mountedRequests);
      expect(englishAssistiveText(document.body)).toEqual([]);

      // «Отмена» закрывает окно без запросов.
      await user.click(cancelButton());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(mountedRequests);

      // Снова открыть: ввод, который не приводится к формату, — сообщение под «Сумма», запроса нет.
      await user.click(addButton());
      await user.type(amountInput(), 'abc');
      await user.click(submitButton());
      await waitFor(() => expect(messagesUnder(AMOUNT_LABEL)).toEqual([AMOUNT_INVALID_MESSAGE]));
      expect(dialog()).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(mountedRequests);

      // Нулевая сумма — другое сообщение.
      await user.clear(amountInput());
      await user.type(amountInput(), '0,00');
      await user.click(submitButton());
      await waitFor(() => expect(messagesUnder(AMOUNT_LABEL)).toEqual([AMOUNT_ZERO_MESSAGE]));
      expect(fetchMock).toHaveBeenCalledTimes(mountedRequests);

      // Группе «Запланировано» нужна дата: под «Дата» ровно одно сообщение — правило группы,
      // а не правила формата (пустое значение формат пропускает).
      await user.selectOptions(groupSelect(), 'planned');
      setDate('');
      await user.click(submitButton());
      await waitFor(() => expect(messagesUnder(DATE_LABEL)).toEqual([GROUP_DATE_REQUIRED_MESSAGE]));
      expect(withinDialog().queryByText(DATE_REQUIRED_MESSAGE)).not.toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(mountedRequests);

      // Перед отправкой дата снова сегодня. Ответ создания висит, пока тест его не отпустит:
      // два нажатия «Добавить» до ответа — один запрос.
      let releaseCreate!: () => void;
      server.create = (request) =>
        new Promise<Response>((resolve) => {
          releaseCreate = () => resolve(commitCreate(server, request));
        });
      // Итоги после расхода в «Куплено»: баланс уменьшился на сумму, прогноз прежний.
      server.balances = () => balancesResponse('-1284.60', '-640.30');
      setDate(TODAY);
      await user.clear(amountInput());
      await user.type(amountInput(), '1234,5');
      await user.type(descriptionInput(), 'Продукты');
      await user.selectOptions(groupSelect(), 'purchased');
      await user.click(submitButton());
      await user.click(submitButton());

      await waitFor(() => expect(requestsTo(fetchMock, OPERATIONS)).toHaveLength(1));
      const [[, createInit]] = requestsTo(fetchMock, OPERATIONS);
      expect(createInit?.method).toBe('POST');
      expect(authorizationOf(createInit)).toMatch(/^Bearer \S+$/);
      expect(String(createInit?.body)).toBe(
        '{"amount":"1234.50","type":"expense","group":"purchased","description":"Продукты","date":"2026-12-20"}',
      );
      expect(submitButton()).toBeDisabled();

      // После 201 окно закрыто, списки и итоги запрошены заново, новая строка — в «Куплено».
      await act(async () => {
        releaseCreate();
      });
      // Дальнейшие создания сервер выполняет сразу.
      server.create = (request) => Promise.resolve(commitCreate(server, request));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() =>
        expect(within(panel('Куплено')).getAllByRole('listitem')).toHaveLength(3),
      );
      expect(requestsTo(fetchMock, PURCHASED_TAB)).toHaveLength(2);
      expect(requestsTo(fetchMock, BALANCES)).toHaveLength(2);
      const created: Pick<OperationResponse, 'amount' | 'type'> = {
        amount: '1234.50',
        type: 'expense',
      };
      const createdRow = within(panel('Куплено'))
        .getAllByRole('listitem')
        .find((row) => amountOf(row) === signedAmount(created));
      expect(createdRow).toHaveTextContent('Продукты');
      await waitFor(() => expect(valueUnder(BALANCE_LABEL)).toBe(formatMoney('-1284.60')));
      expect(valueUnder(PROJECTED_LABEL)).toBe(formatMoney('-640.30'));
      const balanceBefore = valueUnder(BALANCE_LABEL);
      const projectedBefore = valueUnder(PROJECTED_LABEL);

      // Кандидат с очищенной датой: пустая дата уходит как null, открывается вкладка «Кандидат»
      // с новой строкой, итоги прежние — кандидаты не считаются.
      await user.click(addButton());
      await user.type(amountInput(), '500');
      await user.type(descriptionInput(), 'Кофеварка');
      await user.selectOptions(groupSelect(), 'candidate');
      setDate('');
      await user.click(submitButton());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(requestsTo(fetchMock, OPERATIONS)).toHaveLength(2);
      expect(String(requestsTo(fetchMock, OPERATIONS)[1]?.[1]?.body)).toBe(
        '{"amount":"500.00","type":"expense","group":"candidate","description":"Кофеварка","date":null}',
      );
      expect(tab('Кандидат')).toHaveAttribute('aria-selected', 'true');
      expect(currentAddress()).toBe(`${CASH_PATH}?group=candidate`);
      expect(await within(panel('Кандидат')).findByText('Кофеварка')).toBeInTheDocument();
      expect(requestsTo(fetchMock, CANDIDATE_TAB)).toHaveLength(1);
      await waitFor(() => expect(requestsTo(fetchMock, BALANCES)).toHaveLength(3));
      expect(valueUnder(BALANCE_LABEL)).toBe(balanceBefore);
      expect(valueUnder(PROJECTED_LABEL)).toBe(projectedBefore);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Изменение операции: нажатие строки открывает «Изменение операции» с полями операции; новая сумма, описание и «Доход» — один PATCH со всеми пятью полями; после 200 окно закрыто, строка и итоги обновлены; смена группы на «Кандидат» переносит строку в «Кандидат», меняет «Баланс» и возвращает фокус на «Добавить операцию»; «Отмена» — без запроса', async () => {
    const server = createServer();
    // Итоги сервера после каждого сохранения: доход 1500.00 вместо расхода 100.10 в «Куплено»,
    // затем доход уходит в кандидаты.
    const balancesAfterSave = [
      () => balancesResponse('1550.00', '-640.30'),
      () => balancesResponse('50.00', '-640.30'),
    ];
    server.update = (request, operationId) => {
      server.balances = balancesAfterSave.shift() ?? server.balances;
      return Promise.resolve(commitUpdate(server, request, operationId));
    };
    const fetchMock = stubNetwork(server);
    const user = userEvent.setup();
    renderAccountScreen(CASH.id);
    expect(await screen.findByText('Продукты')).toBeInTheDocument();
    const patchPath = `/api/operations/${GROCERIES.id}`;
    const patches = () => requestsTo(fetchMock, patchPath);

    // Нажатие строки: окно изменения с заполненными полями этой операции.
    await user.click(openRow('Продукты'));
    expect(dialog()).toHaveAccessibleName(EDIT_DIALOG_TITLE);
    expect(amountInput()).toHaveValue(GROCERIES.amount);
    expect(descriptionInput()).toHaveValue('Продукты');
    expect(withinDialog().getByRole('radio', { name: EXPENSE_LABEL })).toBeChecked();
    expect(withinDialog().getByRole('radio', { name: INCOME_LABEL })).not.toBeChecked();
    expect(dateInput()).toHaveValue('2026-12-20');
    expect(groupSelect()).toHaveValue('purchased');
    expect(withinDialog().getByRole('button', { name: SAVE_BUTTON })).toBeInTheDocument();

    // Сумма, описание и тип: один PATCH с телом всех пяти полей.
    await user.clear(amountInput());
    await user.type(amountInput(), '1500');
    await user.clear(descriptionInput());
    await user.type(descriptionInput(), 'Продукты и бытовая химия');
    await user.click(withinDialog().getByText(INCOME_LABEL));
    expect(withinDialog().getByRole('radio', { name: INCOME_LABEL })).toBeChecked();
    await user.click(submitButton());

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches()).toHaveLength(1);
    const [[, patchInit]] = patches();
    expect(patchInit?.method).toBe('PATCH');
    expect(authorizationOf(patchInit)).toMatch(/^Bearer \S+$/);
    expect(String(patchInit?.body)).toBe(
      '{"amount":"1500.00","type":"income","group":"purchased","description":"Продукты и бытовая химия","date":"2026-12-20"}',
    );

    // После 200 окно закрыто, строка и итоги обновлены.
    await waitFor(() =>
      expect(amountOf(rowOf('Продукты и бытовая химия'))).toBe(
        signedAmount({ amount: '1500.00', type: 'income' }),
      ),
    );
    expect(within(panel('Куплено')).getAllByRole('listitem')).toHaveLength(2);
    await waitFor(() => expect(valueUnder(BALANCE_LABEL)).toBe(formatMoney('1550.00')));
    expect(valueUnder(PROJECTED_LABEL)).toBe(formatMoney('-640.30'));
    expect(requestsTo(fetchMock, PURCHASED_TAB)).toHaveLength(2);
    expect(requestsTo(fetchMock, BALANCES)).toHaveLength(2);

    // Смена группы: после 200 строки нет в «Куплено», она есть в «Кандидат», «Баланс» изменился.
    await user.click(openRow('Продукты и бытовая химия'));
    expect(dialog()).toHaveAccessibleName(EDIT_DIALOG_TITLE);
    // Обновление списка «Куплено» после сохранения висит, пока тест его не отпустит: окно
    // закрывается, когда кнопка строки ещё в документе (как в браузере, где ответ не мгновенен).
    let releaseList!: () => void;
    const commitSave = server.update;
    server.update = (request, operationId) => {
      fetchMock.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            releaseList = () => resolve(operationsResponse(server.lists.purchased));
          }),
      );
      return commitSave(request, operationId);
    };
    await user.selectOptions(groupSelect(), 'candidate');
    await user.click(submitButton());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Строка уходит в другую вкладку: фокус — на «Добавить операцию», а не на кнопку строки,
    // которую обновление списка размонтирует.
    await waitFor(() => expect(document.activeElement).toBe(addButton()));
    await act(async () => {
      releaseList();
    });
    await waitFor(() =>
      expect(
        within(panel('Куплено')).queryByText('Продукты и бытовая химия'),
      ).not.toBeInTheDocument(),
    );
    expect(patches()).toHaveLength(2);
    await waitFor(() => expect(valueUnder(BALANCE_LABEL)).toBe(formatMoney('50.00')));
    await user.click(tab('Кандидат'));
    expect(
      await within(panel('Кандидат')).findByText('Продукты и бытовая химия'),
    ).toBeInTheDocument();

    // «Отмена» закрывает окно без запроса.
    await user.click(openRow('Продукты и бытовая химия'));
    expect(dialog()).toHaveAccessibleName(EDIT_DIALOG_TITLE);
    await user.click(cancelButton());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(patches()).toHaveLength(2);
  });

  it('Удаление операции: «Удалить операцию» — в том же окне «Удалить операцию?» с кнопками «Удалить» и «Отмена», запроса нет; «Отмена» и Escape — возврат к форме изменения с введённой до подтверждения суммой, запроса нет; «Удалить» дважды — один DELETE; после 204 окно закрыто, списки и итоги запрошены заново, строки нет; единственная во вкладке — пустое состояние; 404 — «Эта операция больше недоступна.», «Удалить» недоступна, «Отмена» закрывает окно', async () => {
    const server = createServer();
    const fetchMock = stubNetwork(server);
    const user = userEvent.setup();
    renderAccountScreen(CASH.id);
    expect(await screen.findByText('Продукты')).toBeInTheDocument();
    const groceriesPath = `/api/operations/${GROCERIES.id}`;
    const deletes = () => requestsTo(fetchMock, groceriesPath);

    // «Удалить операцию» — подтверждение в том же окне: заголовок, текст и кнопки; запроса нет.
    await user.click(openRow('Продукты'));
    expect(deleteAction()).toHaveClass('accounts-dialog__button');
    expect(withinDialog().queryByRole('button', { name: DELETE_BUTTON })).not.toBeInTheDocument();
    // Сумма изменена до подтверждения.
    await user.clear(amountInput());
    await user.type(amountInput(), '1500');
    await user.click(deleteAction());
    expect(dialog()).toHaveAccessibleName(DELETE_DIALOG_TITLE);
    expect(withinDialog().getByText(DELETE_OPERATION_CONFIRMATION)).toBeInTheDocument();
    expect(deleteButton()).toHaveClass('accounts-dialog__button', 'ant-btn-dangerous');
    expect(cancelButton()).toBeInTheDocument();
    expect(deletes()).toHaveLength(0);

    // «Отмена» — возврат к форме изменения той же операции с введённой до подтверждения суммой;
    // запроса нет.
    await user.click(cancelButton());
    expect(dialog()).toHaveAccessibleName(EDIT_DIALOG_TITLE);
    expect(amountInput()).toHaveValue('1500');
    expect(withinDialog().queryByText(DELETE_OPERATION_CONFIRMATION)).not.toBeInTheDocument();
    expect(deletes()).toHaveLength(0);

    // Escape — то же.
    await user.click(deleteAction());
    expect(dialog()).toHaveAccessibleName(DELETE_DIALOG_TITLE);
    await user.keyboard('{Escape}');
    expect(dialog()).toHaveAccessibleName(EDIT_DIALOG_TITLE);
    expect(deletes()).toHaveLength(0);

    // «Удалить» дважды до ответа — один DELETE; пока запрос в полёте, обе кнопки недоступны.
    let releaseDelete!: () => void;
    server.remove = (operationId) =>
      new Promise<Response>((resolve) => {
        releaseDelete = () => resolve(commitRemove(server, operationId));
      });
    await user.click(deleteAction());
    await user.click(deleteButton());
    await user.click(deleteButton());
    await waitFor(() => expect(deletes()).toHaveLength(1));
    const [[, deleteInit]] = deletes();
    expect(deleteInit?.method).toBe('DELETE');
    expect(authorizationOf(deleteInit)).toMatch(/^Bearer \S+$/);
    expect(deleteButton()).toBeDisabled();
    expect(cancelButton()).toBeDisabled();

    // После 204 окно закрыто, списки и итоги запрошены заново, строки нет.
    await act(async () => {
      releaseDelete();
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(panel('Куплено')).queryByText('Продукты')).not.toBeInTheDocument();
    expect(within(panel('Куплено')).getAllByRole('listitem')).toHaveLength(1);
    expect(requestsTo(fetchMock, PURCHASED_TAB)).toHaveLength(2);
    expect(requestsTo(fetchMock, BALANCES)).toHaveLength(2);

    // Единственная операция вкладки удалена — пустое состояние.
    server.remove = (operationId) => Promise.resolve(commitRemove(server, operationId));
    await user.click(tab('Кандидат'));
    expect(await within(panel('Кандидат')).findByText('Телевизор')).toBeInTheDocument();
    await user.click(openRow('Телевизор'));
    await user.click(deleteAction());
    await user.click(deleteButton());
    expect(await screen.findByText(EMPTY_MESSAGES.candidate)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, `/api/operations/${TV.id}`)).toHaveLength(1);

    // Окончательный отказ относится ко всему окну: 404 на удаление — «Удалить» недоступна,
    // а «Отмена» закрывает окно, не возвращая к форме.
    server.remove = () => Promise.resolve(jsonResponse({ detail: 'Not Found' }, 404));
    await user.click(tab('Запланировано'));
    expect(await within(panel('Запланировано')).findByText('Ремонт')).toBeInTheDocument();
    await user.click(openRow('Ремонт'));
    await user.click(deleteAction());
    await user.click(deleteButton());
    expect(await withinDialog().findByRole('alert')).toHaveTextContent(
      OPERATION_UNAVAILABLE_MESSAGE,
    );
    expect(deleteButton()).toBeDisabled();
    expect(cancelButton()).toBeEnabled();
    await user.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Отказы и фокус: 502 на изменение — окно открыто с общим сообщением и «Повторить» (один новый запрос), после 200 фокус на кнопке строки; 422 на создание — «Проверьте поля операции.» без «Повторить», значения на месте; 404 на изменение — «Эта операция больше недоступна.», «Сохранить» и «Удалить операцию» недоступны, «Отмена» доступна, новый GET /api/accounts, после «Отмены» фокус на «Добавить операцию»; 404 на создание — «Этот счёт больше недоступен.»; «Отмена» окна создания — фокус на «Добавить операцию»; цели нажатия — шесть классов, правила не ниже 44 px; 401 — токен удалён, экран входа, окна нет', async () => {
    const server = createServer();
    const fetchMock = stubNetwork(server);
    // Ловушка фокуса включена: синхронный `.focus()` при закрытии окна вернул бы фокус в окно.
    const disableFocusTrap = enableFocusTrap();
    try {
      const user = userEvent.setup();
      renderAccountScreen(CASH.id);
      expect(await screen.findByText('Продукты')).toBeInTheDocument();
      const groceriesPath = `/api/operations/${GROCERIES.id}`;
      const patches = () => requestsTo(fetchMock, groceriesPath);
      const row = openRow('Продукты');

      // Нет связи на изменение (502 с пустым телом): окно открыто с общим сообщением и «Повторить».
      server.update = () => Promise.resolve(emptyResponse(502));
      await user.click(row);
      await user.click(submitButton());
      expect(await withinDialog().findByRole('alert')).toHaveTextContent(
        SERVER_UNREACHABLE_MESSAGE,
      );
      expect(patches()).toHaveLength(1);
      // Кнопки окна — с классом цели нажатия, «Повторить» в уведомлении в том числе.
      for (const button of [submitButton(), cancelButton(), retryButton()]) {
        expect(button).toHaveClass('accounts-dialog__button');
      }

      // «Повторить» — один новый запрос; после 200 окно закрыто, фокус — на кнопке строки.
      server.update = (request, operationId) =>
        Promise.resolve(commitUpdate(server, request, operationId));
      await user.click(retryButton());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(patches()).toHaveLength(2);
      await waitFor(() => expect(row).toHaveFocus());

      // 422 на создание: сообщение без «Повторить», введённые значения на месте.
      server.create = () => Promise.resolve(jsonResponse({ detail: 'Validation Error' }, 422));
      await user.click(addButton());
      await user.type(amountInput(), '1234,56');
      await user.type(descriptionInput(), 'Продукты');
      await user.click(submitButton());
      expect(await withinDialog().findByRole('alert')).toHaveTextContent(
        OPERATION_REJECTED_MESSAGE,
      );
      expect(withinDialog().queryByRole('button', { name: RETRY_LABEL })).not.toBeInTheDocument();
      expect(amountInput()).toHaveValue('1234,56');
      expect(descriptionInput()).toHaveValue('Продукты');
      await user.click(cancelButton());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      // 404 на изменение — окончательный отказ: отправка и удаление недоступны, «Отмена»
      // доступна, список счетов запрошен заново; после «Отмены» фокус — на «Добавить операцию».
      const listRequests = requestsTo(fetchMock, LIST).length;
      server.update = () => Promise.resolve(jsonResponse({ detail: 'Not Found' }, 404));
      await user.click(openRow('Продукты'));
      await user.click(submitButton());
      expect(await withinDialog().findByRole('alert')).toHaveTextContent(
        OPERATION_UNAVAILABLE_MESSAGE,
      );
      expect(submitButton()).toBeDisabled();
      expect(deleteAction()).toBeDisabled();
      expect(cancelButton()).toBeEnabled();
      await waitFor(() => expect(requestsTo(fetchMock, LIST)).toHaveLength(listRequests + 1));
      await user.click(cancelButton());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(addButton()).toHaveFocus());

      // 404 на создание: счёт больше недоступен — окно открыто с сообщением, отправка недоступна.
      // Счёт остаётся и в ответе заглушки после недействительности списка: иначе экран сменился
      // бы на «Счёт не найден» и окно размонтировалось бы раньше проверки.
      server.create = () => Promise.resolve(jsonResponse({ detail: 'Not Found' }, 404));
      await user.click(addButton());
      await user.type(amountInput(), '500');
      await user.click(submitButton());
      expect(await withinDialog().findByRole('alert')).toHaveTextContent(
        ACCOUNT_UNAVAILABLE_MESSAGE,
      );
      expect(submitButton()).toBeDisabled();
      await user.click(cancelButton());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      // «Отмена» окна создания — фокус на «Добавить операцию».
      await user.click(addButton());
      expect(dialog()).toHaveAccessibleName(CREATE_DIALOG_TITLE);
      await user.click(cancelButton());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(addButton()).toHaveFocus());

      // Цели нажатия: вкладка, кнопки строки, «Добавить операцию», «К счетам» и кнопки окна
      // несут свои классы, а правило каждого класса в стилях задаёт не ниже 44 px.
      expect(tab('Куплено')).toHaveClass('group-tabs__tab');
      expect(row).toHaveClass('operation-row__open');
      expect(addButton()).toHaveClass('account-add-operation');
      expect(screen.getByRole('link', { name: BACK_TO_ACCOUNTS })).toHaveClass('account-back');
      await user.click(tab('Кандидат'));
      expect(await within(panel('Кандидат')).findByText('Телевизор')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: `${transitionLabel('planned')} «Телевизор»` }),
      ).toHaveClass('operation-row__action');
      const css = shellCss();
      for (const selector of [
        '.group-tabs__tab',
        '.operation-row__open',
        '.operation-row__action',
        '.account-add-operation',
        '.account-back',
        '.accounts-dialog__button',
      ]) {
        const rule = cssRule(css, selector);
        expect(rule, selector).not.toBe('');
        expect(pixels(rule, 'min-height'), selector).toBeGreaterThanOrEqual(44);
      }

      // 401 на создание: токен удалён, показан экран входа, окна и его уведомления нет.
      server.create = () => Promise.resolve(unauthorized());
      await user.click(addButton());
      await user.type(amountInput(), '500');
      await user.click(submitButton());
      expect(await screen.findAllByText(TELEGRAM_REQUIRED_HEADING)).not.toHaveLength(0);
      expect(window.localStorage.getItem('budgen.access_token')).toBeNull();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      disableFocusTrap();
    }
  });
});
