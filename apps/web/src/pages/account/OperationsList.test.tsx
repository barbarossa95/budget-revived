import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { getGetAccountsByAccountIdOperationsQueryKey } from '../../shared/api/generated';
import { SERVER_UNREACHABLE_MESSAGE, UNEXPECTED_RESPONSE_MESSAGE } from '../../shared/api/errors';
import type { OperationListResponse, OperationResponse } from '../../shared/api/generated/model';
import { CASH, accountsResponse } from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import { authorizationOf, emptyResponse, requestsTo } from '../../test/auth';
import {
  BALANCES_PATH,
  CANDIDATES,
  GROCERIES,
  OPERATIONS_PATH,
  PLANNED,
  PURCHASED,
  balancesResponse,
  operationsResponse,
  renderAccountScreen,
} from '../../test/operations';
import { RETRY_LABEL } from '../accounts/messages';
import { EMPTY_HINTS, EMPTY_MESSAGES, OPERATIONS_LOADING_MESSAGE } from './messages';

const LIST = '/api/accounts';
const BALANCES = BALANCES_PATH(CASH.id);
const PURCHASED_TAB = `${OPERATIONS_PATH(CASH.id)}?group=purchased`;
const PLANNED_TAB = `${OPERATIONS_PATH(CASH.id)}?group=planned`;
const CANDIDATE_TAB = `${OPERATIONS_PATH(CASH.id)}?group=candidate`;

/** Купленная операция «Бензин» — 22 декабря. */
const FUEL: OperationResponse = {
  ...GROCERIES,
  id: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f',
  amount: '60.00',
  description: 'Бензин',
  date: '2026-12-22',
};

/** Купленная операция «Хлеб» — 18 декабря. */
const BREAD: OperationResponse = {
  ...GROCERIES,
  id: 'd2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60',
  amount: '45.50',
  description: 'Хлеб',
  date: '2026-12-18',
};

/** Ответ сервера вкладки «Куплено»: порядок сервера, а не алфавитный. */
const SERVER_ORDER: OperationListResponse = [FUEL, GROCERIES, BREAD];

/** Один исход запроса списка операций: ответ или отказ. */
type Outcome = () => Promise<Response>;

/** Очередь исходов запросов списка операций; пустая очередь — сетевой сбой. */
type OutcomeQueue = Outcome[];

const failed = (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));
const next = (queue: OutcomeQueue): Promise<Response> => (queue.shift() ?? failed)();

/**
 * Заглушка сети экрана счёта «Наличные»: список счетов и итоги отвечают по контракту,
 * список операций — функцией `operations` по адресу запроса (с параметром группы);
 * прочие адреса — сетевой сбой.
 */
const stubNetwork = (operations: (path: string) => Promise<Response>) => {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((url) => {
    const path = String(url);
    if (path === LIST) return Promise.resolve(accountsResponse([CASH]));
    if (path === BALANCES) return Promise.resolve(balancesResponse());
    if (path.startsWith(OPERATIONS_PATH(CASH.id))) return operations(path);
    return failed();
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const tab = (name: string) =>
  within(screen.getByRole('tablist', { name: 'Группы операций' })).getByRole('tab', { name });

/** Описания строк таблицы внутри панели — в порядке документа; первая строка — заголовки столбцов. */
const descriptionsOf = (panel: HTMLElement): (string | null)[] =>
  within(panel)
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector('.operations-table__description')?.textContent ?? null);

describe('Список операций вкладки на экране счёта', () => {
  it('Состояния списка: пока ответа нет — индикатор и «Загружаем операции…» без строк и пустого состояния; 502 с пустым телом — общее сообщение и «Повторить», после повтора — строки; пустая вкладка — сообщение и подсказка без ошибки; 200 с пустым телом — «Не удалось прочитать ответ сервера. Попробуйте позже.»; показанные строки при неудачном обновлении остаются с уведомлением над списком', async () => {
    // Список операций отвечает по очереди: первый запрос висит, пока тест не завершит его
    // ответом 502; повтор отвечает строками «Куплено»; «Кандидат» — пустым списком;
    // «Запланировано» — нечитаемым ответом, затем строками, затем неудачным обновлением.
    const outcomes: OutcomeQueue = [];
    let releaseFirst!: (response: Response) => void;
    outcomes.push(
      () =>
        new Promise<Response>((resolve) => {
          releaseFirst = resolve;
        }),
    );
    const fetchMock = stubNetwork(() => next(outcomes));
    const { queryClient } = renderAccountScreen(CASH.id);
    const user = userEvent.setup();

    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();

    // Ответ ещё не получен: индикатор и текст загрузки; ни строк, ни пустого состояния,
    // ни сообщения об ошибке.
    expect(screen.getByText(OPERATIONS_LOADING_MESSAGE)).toBeInTheDocument();
    expect(document.querySelector('.ant-spin[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryAllByRole('row')).toHaveLength(0);
    expect(screen.queryByText(EMPTY_MESSAGES.purchased)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, PURCHASED_TAB)).toHaveLength(1));

    // Сбой первого запроса: общее сообщение и «Повторить», технических строк нет.
    await act(async () => {
      releaseFirst(emptyResponse(502));
    });
    const failureAlert = await screen.findByRole('alert');
    expect(failureAlert).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    const retryButton = within(failureAlert).getByRole('button', { name: RETRY_LABEL });
    expect(screen.queryAllByRole('row')).toHaveLength(0);
    expect(screen.queryByText(EMPTY_MESSAGES.purchased)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Bad Gateway|502/);

    // Повтор: один новый запрос, уведомление ушло, показаны строки ответа.
    outcomes.push(() => Promise.resolve(operationsResponse(PURCHASED)));
    await user.click(retryButton);
    expect(await screen.findByText('Продукты')).toBeInTheDocument();
    expect(screen.getByText('Возврат долга')).toBeInTheDocument();
    // Строка заголовков столбцов и две строки операций.
    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(OPERATIONS_LOADING_MESSAGE)).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, PURCHASED_TAB)).toHaveLength(2);

    // Пустая вкладка: сообщение и подсказка, строк и сообщения об ошибке нет.
    outcomes.push(() => Promise.resolve(operationsResponse([])));
    await user.click(tab('Кандидат'));
    expect(await screen.findByText(EMPTY_MESSAGES.candidate)).toBeInTheDocument();
    expect(screen.getByText(EMPTY_HINTS.candidate)).toBeInTheDocument();
    expect(screen.queryAllByRole('row')).toHaveLength(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(OPERATIONS_LOADING_MESSAGE)).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, CANDIDATE_TAB)).toHaveLength(1);

    // Ответ не по контракту: сообщение о нечитаемом ответе и «Повторить»; экран на месте.
    outcomes.push(() => Promise.resolve(emptyResponse(200)));
    await user.click(tab('Запланировано'));
    const unreadableAlert = await screen.findByRole('alert');
    expect(unreadableAlert).toHaveTextContent(UNEXPECTED_RESPONSE_MESSAGE);
    expect(within(unreadableAlert).getByRole('button', { name: RETRY_LABEL })).toBeInTheDocument();
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();
    expect(screen.queryAllByRole('row')).toHaveLength(0);
    expect(screen.queryByText(EMPTY_MESSAGES.planned)).not.toBeInTheDocument();

    // Повтор успешен: показаны строки вкладки.
    outcomes.push(() => Promise.resolve(operationsResponse(PLANNED)));
    await user.click(within(unreadableAlert).getByRole('button', { name: RETRY_LABEL }));
    expect(await screen.findByText('Ремонт')).toBeInTheDocument();
    expect(screen.getByText('Премия')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Неудачное обновление: строки остаются, уведомление — над списком, состояния загрузки нет.
    outcomes.push(() => failed());
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: getGetAccountsByAccountIdOperationsQueryKey(CASH.id, { group: 'planned' }),
      });
    });
    const refreshAlert = await screen.findByRole('alert');
    expect(refreshAlert).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    expect(within(refreshAlert).getByRole('button', { name: RETRY_LABEL })).toBeInTheDocument();
    expect(screen.getByText('Ремонт')).toBeInTheDocument();
    expect(screen.getByText('Премия')).toBeInTheDocument();
    const table = within(screen.getByRole('tabpanel', { name: 'Запланировано' })).getByRole(
      'table',
    );
    expect(
      refreshAlert.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(OPERATIONS_LOADING_MESSAGE)).not.toBeInTheDocument();
    expect(document.querySelector('.ant-spin[aria-busy="true"]')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Failed to fetch');
    expect(requestsTo(fetchMock, PLANNED_TAB)).toHaveLength(3);

    expect(englishAssistiveText(document.body)).toEqual([]);
  });

  it('Порядок сервера и параметр группы: три купленных операции — «Бензин», «Продукты», «Хлеб» — строками в порядке ответа сервера; запрос /api/accounts/<id>/operations?group=purchased с Authorization; вкладка «Кандидат» — ?group=candidate и только кандидаты', async () => {
    const fetchMock = stubNetwork((path) =>
      Promise.resolve(operationsResponse(path === CANDIDATE_TAB ? CANDIDATES : SERVER_ORDER)),
    );
    renderAccountScreen(CASH.id);
    const user = userEvent.setup();

    // Вкладка «Куплено»: строки в порядке ответа сервера — как в «Список операций вкладки».
    expect(await screen.findByText('Хлеб')).toBeInTheDocument();
    const purchased = screen.getByRole('tabpanel', { name: 'Куплено' });
    expect(descriptionsOf(purchased)).toEqual(['Бензин', 'Продукты', 'Хлеб']);
    // Строка заголовков столбцов и три строки операций.
    expect(within(purchased).getAllByRole('row')).toHaveLength(4);
    expect(requestsTo(fetchMock, PURCHASED_TAB)).toHaveLength(1);
    expect(authorizationOf(requestsTo(fetchMock, PURCHASED_TAB)[0]?.[1])).toMatch(/^Bearer \S+$/);

    // Вкладка «Кандидат»: запрошен список своей группы, показаны только кандидаты.
    await user.click(tab('Кандидат'));
    expect(await screen.findByText('Телевизор')).toBeInTheDocument();
    const candidates = screen.getByRole('tabpanel', { name: 'Кандидат' });
    expect(descriptionsOf(candidates)).toEqual(['Телевизор']);
    expect(requestsTo(fetchMock, CANDIDATE_TAB)).toHaveLength(1);
    expect(authorizationOf(requestsTo(fetchMock, CANDIDATE_TAB)[0]?.[1])).toMatch(/^Bearer \S+$/);
    // Список «Куплено» повторно не запрашивался и с кандидатами не смешивался.
    expect(requestsTo(fetchMock, PURCHASED_TAB)).toHaveLength(1);

    expect(englishAssistiveText(document.body)).toEqual([]);
  });
});
