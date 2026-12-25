import { App } from '../app/App';
import type {
  AccountBalancesResponse,
  OperationListResponse,
  OperationResponse,
} from '../shared/api/generated/model';

import { jsonResponse } from './auth';
import { renderApp } from './render';

/*
 * Фикстуры и помощники экрана счёта. Типы — только сгенерированные: рукописных типов
 * данных API в тестах нет.
 */

/** Расход «Продукты» на 100.10 — 20 декабря, куплено. */
export const GROCERIES: OperationResponse = {
  id: '6d1f0e2c-3b4a-4d5e-9f60-7a8b9c0d1e2f',
  amount: '100.10',
  type: 'expense',
  description: 'Продукты',
  date: '2026-12-20',
  group: 'purchased',
  created_at: '2026-12-20T10:00:00Z',
};

/** Доход «Возврат долга» на 50.00 — 18 декабря, куплено. */
export const REFUND: OperationResponse = {
  id: '7e2a1f3d-4c5b-4e6f-8a71-9b0c1d2e3f4a',
  amount: '50.00',
  type: 'income',
  description: 'Возврат долга',
  date: '2026-12-18',
  group: 'purchased',
  created_at: '2026-12-18T09:00:00Z',
};

/** Расход «Ремонт» на 600.20 — 25 декабря, запланировано. */
export const REPAIR: OperationResponse = {
  id: '8f3b2e4e-5d6c-4f7a-9b82-0c1d2e3f4a5b',
  amount: '600.20',
  type: 'expense',
  description: 'Ремонт',
  date: '2026-12-25',
  group: 'planned',
  created_at: '2026-12-19T12:00:00Z',
};

/** Доход «Премия» на 10.00 — 28 декабря, запланировано. */
export const BONUS: OperationResponse = {
  id: '9a4c3f5f-6e7d-4a8b-8c93-1d2e3f4a5b6c',
  amount: '10.00',
  type: 'income',
  description: 'Премия',
  date: '2026-12-28',
  group: 'planned',
  created_at: '2026-12-19T12:30:00Z',
};

/** Расход «Телевизор» на 999.99 — кандидат без даты. */
export const TV: OperationResponse = {
  id: 'ab5d4a6a-7f8e-4b9c-8da4-2e3f4a5b6c7d',
  amount: '999.99',
  type: 'expense',
  description: 'Телевизор',
  date: null,
  group: 'candidate',
  created_at: '2026-12-21T08:00:00Z',
};

/** Доход 500.00 без описания — фикстура теста строки; в списки вкладок не входит. */
export const NO_DESCRIPTION: OperationResponse = {
  id: 'bc6e5b7b-8a9f-4c0d-9eb5-3f4a5b6c7d8e',
  amount: '500.00',
  type: 'income',
  description: null,
  date: '2026-12-15',
  group: 'purchased',
  created_at: '2026-12-15T10:00:00Z',
};

/** Купленные операции: −100.10 + 50.00 = −50.10 — баланс по умолчанию `balancesResponse`. */
export const PURCHASED: OperationListResponse = [GROCERIES, REFUND];

/** Запланированные операции: −600.20 + 10.00 — дают прогноз −640.30 по умолчанию. */
export const PLANNED: OperationListResponse = [REPAIR, BONUS];

/** Кандидаты — не считаются ни в балансе, ни в прогнозе. */
export const CANDIDATES: OperationListResponse = [TV];

/** Ответ 200 итогов счёта; по умолчанию — числа сценария API для списков выше. */
export const balancesResponse = (balance = '-50.10', projected = '-640.30') => {
  const balances: AccountBalancesResponse = { balance, projected_balance: projected };
  return jsonResponse(balances, 200);
};

/** Ответ 200 списком операций. */
export const operationsResponse = (list: OperationListResponse) => jsonResponse(list, 200);

/** Настоящее приложение на `/accounts/<id>` (или `/accounts/<id>?group=<group>`) с сессией. */
export const renderAccountScreen = (accountId: string, group?: OperationResponse['group']) =>
  renderApp(<App />, {
    initialEntries: [
      group === undefined ? `/accounts/${accountId}` : `/accounts/${accountId}?group=${group}`,
    ],
    signedIn: true,
  });

/** Адрес списка операций счёта (без параметра группы). */
export const OPERATIONS_PATH = (accountId: string) => `/api/accounts/${accountId}/operations`;

/** Адрес итогов счёта. */
export const BALANCES_PATH = (accountId: string) => `/api/accounts/${accountId}/balances`;

/** Адрес перехода операции. */
export const TRANSITION_PATH = (operationId: string) => `/api/operations/${operationId}/transition`;
