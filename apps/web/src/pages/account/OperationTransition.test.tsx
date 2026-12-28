import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { REQUEST_FAILED_MESSAGE, SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import type { OperationListResponse, OperationResponse } from '../../shared/api/generated/model';
import { CASH, accountsResponse } from '../../test/accounts';
import { authorizationOf, jsonResponse, requestsTo } from '../../test/auth';
import {
  BALANCES_PATH,
  BONUS,
  CANDIDATES,
  OPERATIONS_PATH,
  PLANNED,
  PURCHASED,
  REPAIR,
  TV,
  TRANSITION_PATH,
  balancesResponse,
  operationsResponse,
  renderAccountScreen,
} from '../../test/operations';
import { RETRY_LABEL } from '../accounts/messages';
import {
  BALANCE_LABEL,
  CLOSE_ACTION,
  EMPTY_MESSAGES,
  PROJECTED_LABEL,
  TRANSITION_FAILED_TITLE,
} from './messages';
import { formatMoney } from './money';
import { isOperationGroup } from './operationGroups';

/*
 * Ожидаемые итоги собираются из `money.ts` (`formatMoney`), а не набираются буквально: неразрывный
 * пробел и типографский минус в исходнике неразличимы для глаза. Сравнение цифр — по `textContent`:
 * `toHaveTextContent` схлопнул бы неразрывный пробел в обычный.
 */

const LIST = '/api/accounts';
const OPERATIONS = OPERATIONS_PATH(CASH.id);
const BALANCES = BALANCES_PATH(CASH.id);
const PLANNED_TAB = `${OPERATIONS}?group=planned`;
const CANDIDATE_TAB = `${OPERATIONS}?group=candidate`;

/** «Телевизор» после перехода в запланированные: сервер ставит кандидату без даты сегодняшнюю. */
const TV_PLANNED: OperationResponse = { ...TV, group: 'planned', date: '2026-12-20' };

/** «Премия» после перехода в купленные. */
const BONUS_PURCHASED: OperationResponse = { ...BONUS, group: 'purchased' };

/** Один исход запроса перехода: ответ или отказ. */
type Outcome = () => Promise<Response>;

const failed = (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));

/** Состояние сервера теста: списки групп, итоги и очереди исходов переходов. */
interface Server {
  lists: Record<OperationResponse['group'], OperationListResponse>;
  balances: () => Response;
  /** Очереди исходов по идентификатору операции; исчерпана — сетевой сбой. */
  transitions: Map<string, Outcome[]>;
}

/**
 * Заглушка сети по адресу запроса (экран шлёт три запроса при монтировании, поэтому очередь
 * не подходит): список счетов и итоги счёта «Наличные», список операций — по параметру группы,
 * переход — по идентификатору операции; прочие адреса — сетевой сбой.
 */
const stubNetwork = (server: Server) => {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((url) => {
    const path = String(url);
    if (path === LIST) return Promise.resolve(accountsResponse([CASH]));
    if (path === BALANCES) return Promise.resolve(server.balances());
    if (path.startsWith('/api/operations/')) {
      const operationId = path.slice('/api/operations/'.length, -'/transition'.length);
      return (server.transitions.get(operationId)?.shift() ?? failed)();
    }
    const group = path.startsWith(`${OPERATIONS}?`)
      ? path.slice(`${OPERATIONS}?group=`.length)
      : null;
    if (isOperationGroup(group)) return Promise.resolve(operationsResponse(server.lists[group]));
    return failed();
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

type FetchMock = ReturnType<typeof stubNetwork>;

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

/** Все запросы перехода операции — «METHOD адрес тело» в порядке отправки. */
const transitionCalls = (fetchMock: FetchMock, operationId: string): string[] =>
  requestsTo(fetchMock, TRANSITION_PATH(operationId)).map(
    ([url, init]) => `${init?.method ?? 'GET'} ${String(url)} ${String(init?.body)}`,
  );

/** Сервер перевёл операцию: из списка прежней группы — в начало списка новой. */
const move = (
  server: Server,
  operationId: string,
  from: OperationResponse['group'],
  to: OperationResponse['group'],
  operation: OperationResponse,
): void => {
  server.lists[from] = server.lists[from].filter(({ id }) => id !== operationId);
  server.lists[to] = [operation, ...server.lists[to]];
};

/** Уведомление (`role="alert"`) с заданным текстом сообщения — ждёт его появления. */
const noticeWith = async (text: string): Promise<HTMLElement> => {
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text));
  return screen.getByRole('alert');
};

describe('Переходы между группами на экране счёта', () => {
  it('Переход одним нажатием: «В запланировано» нажата дважды до ответа — один запрос с телом {"to":"planned"} и Authorization, кнопка недоступна; после 200 списки и итоги запрошены заново, строки нет в «Кандидат», она есть в «Запланировано»; 404 на другую операцию — пока переход в полёте, кнопка перехода соседней строки недоступна; «Не удалось выполнить запрос. Попробуйте позже.» без «Повторить», списки и итоги запрошены заново, строка исчезла; нет связи — «Не удалось связаться с сервером. Попробуйте позже.» и «Повторить», строка осталась; после повтора — один новый запрос, строка в «Куплено», «Баланс» изменился, «Прогноз» прежний', async () => {
    // Переходы по операциям: «Телевизор» (кандидат) — ответ висит, пока тест не отпустит его;
    // «Ремонт» (запланирован) — ответ висит, пока тест не отпустит его отказом 404 (операция
    // исчезла); «Премия» (запланирована) — нет связи, а повтор успешен: сервер переводит её
    // в купленные.
    let releaseTv!: (response: Response) => void;
    let releaseRepair!: (response: Response) => void;
    const server: Server = {
      lists: { purchased: [...PURCHASED], planned: [...PLANNED], candidate: [...CANDIDATES] },
      balances: () => balancesResponse(),
      transitions: new Map<string, Outcome[]>([
        [
          TV.id,
          [
            () =>
              new Promise<Response>((resolve) => {
                releaseTv = resolve;
              }),
          ],
        ],
        [
          REPAIR.id,
          [
            () =>
              new Promise<Response>((resolve) => {
                releaseRepair = resolve;
              }),
          ],
        ],
        [
          BONUS.id,
          [
            failed,
            () => {
              move(server, BONUS.id, 'planned', 'purchased', BONUS_PURCHASED);
              // Итоги — числа задания: «Баланс» изменился на сумму дохода, «Прогноз» прежний.
              server.balances = () => balancesResponse('-40.10', '-640.30');
              return Promise.resolve(jsonResponse(BONUS_PURCHASED, 200));
            },
          ],
        ],
      ]),
    };
    const fetchMock = stubNetwork(server);
    const user = userEvent.setup();
    renderAccountScreen(CASH.id, 'candidate');

    // «Кандидат»: кнопка перехода — с классом цели нажатия и доступным именем «текст + операция».
    expect(await screen.findByText('Телевизор')).toBeInTheDocument();
    const tvButton = screen.getByRole('button', { name: 'В запланировано «Телевизор»' });
    expect(tvButton).toHaveClass('operation-row__action', 'accounts-dialog__button');
    expect(tvButton).toHaveTextContent('В запланировано');

    // Два нажатия до ответа: один запрос — с телом и заголовком Authorization; кнопка недоступна.
    await user.click(tvButton);
    await user.click(tvButton);
    expect(transitionCalls(fetchMock, TV.id)).toEqual([
      `POST ${TRANSITION_PATH(TV.id)} {"to":"planned"}`,
    ]);
    expect(authorizationOf(requestsTo(fetchMock, TRANSITION_PATH(TV.id))[0]?.[1])).toMatch(
      /^Bearer \S+$/,
    );
    expect(screen.getByRole('button', { name: 'В запланировано «Телевизор»' })).toBeDisabled();

    // Ответ 200: списки и итоги запрошены заново, строка ушла из «Кандидат» — вкладка пуста,
    // уведомления об отказе нет.
    await act(async () => {
      move(server, TV.id, 'candidate', 'planned', TV_PLANNED);
      releaseTv(jsonResponse(TV_PLANNED, 200));
    });
    expect(await screen.findByText(EMPTY_MESSAGES.candidate)).toBeInTheDocument();
    expect(screen.queryByText('Телевизор')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, CANDIDATE_TAB)).toHaveLength(2);
    expect(requestsTo(fetchMock, BALANCES)).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Во вкладке цели операция есть.
    await user.click(tab('Запланировано'));
    expect(await within(panel('Запланировано')).findByText('Телевизор')).toBeInTheDocument();

    // «Ремонт»: 404 — общее сообщение без «Повторить» (уведомление закрывает «Закрыть»),
    // списки и итоги запрошены заново, строки нет. Список счетов отвечает прежним счётом.
    server.lists.planned = server.lists.planned.filter(({ id }) => id !== REPAIR.id);
    await user.click(screen.getByRole('button', { name: 'В куплено «Ремонт»' }));
    // Пока переход в полёте, недоступна и кнопка перехода другой строки вкладки.
    expect(screen.getByRole('button', { name: 'В куплено «Премия»' })).toBeDisabled();
    // Ответ 404 — операции больше нет.
    await act(async () => {
      releaseRepair(jsonResponse({ detail: 'Not Found' }, 404));
    });
    const notFoundAlert = await noticeWith(REQUEST_FAILED_MESSAGE);
    expect(notFoundAlert).toHaveTextContent(TRANSITION_FAILED_TITLE);
    expect(
      within(notFoundAlert).queryByRole('button', { name: RETRY_LABEL }),
    ).not.toBeInTheDocument();
    expect(within(notFoundAlert).getByRole('button', { name: CLOSE_ACTION })).toBeInTheDocument();
    expect(screen.queryByText('Ремонт')).not.toBeInTheDocument();
    expect(transitionCalls(fetchMock, REPAIR.id)).toEqual([
      `POST ${TRANSITION_PATH(REPAIR.id)} {"to":"purchased"}`,
    ]);
    expect(requestsTo(fetchMock, PLANNED_TAB)).toHaveLength(2);
    expect(requestsTo(fetchMock, BALANCES)).toHaveLength(3);

    // «Премия»: сетевой сбой — общее сообщение с «Повторить», строка осталась; сервер не ответил,
    // поэтому списки и итоги не обновлялись.
    await user.click(screen.getByRole('button', { name: 'В куплено «Премия»' }));
    const networkAlert = await noticeWith(SERVER_UNREACHABLE_MESSAGE);
    expect(networkAlert).toHaveTextContent(TRANSITION_FAILED_TITLE);
    const retryButton = within(networkAlert).getByRole('button', { name: RETRY_LABEL });
    expect(screen.getByText('Премия')).toBeInTheDocument();
    expect(transitionCalls(fetchMock, BONUS.id)).toEqual([
      `POST ${TRANSITION_PATH(BONUS.id)} {"to":"purchased"}`,
    ]);
    expect(requestsTo(fetchMock, PLANNED_TAB)).toHaveLength(2);
    expect(requestsTo(fetchMock, BALANCES)).toHaveLength(3);

    // «Повторить» — тот же переход: ровно один новый запрос; после 200 списки и итоги запрошены
    // заново, строки нет в «Запланировано», уведомление ушло.
    await user.click(retryButton);
    await waitFor(() => expect(screen.queryByText('Премия')).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(transitionCalls(fetchMock, BONUS.id)).toEqual([
      `POST ${TRANSITION_PATH(BONUS.id)} {"to":"purchased"}`,
      `POST ${TRANSITION_PATH(BONUS.id)} {"to":"purchased"}`,
    ]);
    expect(requestsTo(fetchMock, PLANNED_TAB)).toHaveLength(3);
    expect(requestsTo(fetchMock, BALANCES)).toHaveLength(4);

    // Строка — в «Куплено»; итоги обновились: «Баланс» изменился, «Прогноз» прежний.
    await user.click(tab('Куплено'));
    expect(await within(panel('Куплено')).findByText('Премия')).toBeInTheDocument();
    await waitFor(() => expect(valueUnder(BALANCE_LABEL)).toBe(formatMoney('-40.10')));
    expect(valueUnder(PROJECTED_LABEL)).toBe(formatMoney('-640.30'));
  });
});
