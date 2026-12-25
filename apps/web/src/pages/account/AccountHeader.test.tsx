import type { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { getGetAccountsByAccountIdBalancesQueryKey } from '../../shared/api/generated';
import { SERVER_UNREACHABLE_MESSAGE, UNEXPECTED_RESPONSE_MESSAGE } from '../../shared/api/errors';
import { CASH, accountsResponse } from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import { authorizationOf, emptyResponse, requestsTo, stubFetch } from '../../test/auth';
import {
  BALANCES_PATH,
  balancesResponse,
  operationsResponse,
  renderAccountScreen,
} from '../../test/operations';
import { RETRY_LABEL } from '../accounts/messages';
import { BALANCE_PLACEHOLDER } from './AccountHeader';
import { BALANCE_LABEL, PROJECTED_LABEL } from './messages';
import { formatMoney } from './money';

/*
 * Ожидаемые суммы собираются из `money.ts` (`formatMoney`), а не набираются буквально:
 * неразрывный пробел и типографский минус в исходнике неразличимы для глаза. Сравнение —
 * по `textContent`: `toHaveTextContent` и `getByText` схлопывают неразрывный пробел
 * в обычный и не отличили бы его.
 */

const BALANCES = BALANCES_PATH(CASH.id);

/** Цифра под подписью итога («Баланс», «Прогноз»). */
const valueUnder = (label: string): HTMLElement => {
  const value = screen
    .getByText(label)
    .closest('.account-balance')
    ?.querySelector<HTMLElement>('.account-balance__value');
  if (value === null || value === undefined) {
    throw new Error(`Нет цифры под подписью «${label}»`);
  }
  return value;
};

/** Все запросы итогов — «METHOD адрес» в порядке отправки. */
const balanceCalls = (fetchMock: ReturnType<typeof stubFetch>): string[] =>
  requestsTo(fetchMock, BALANCES).map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`);

/**
 * Помечает итоги недействительными — так их обновляют хуки изменений после ответа сервера;
 * ожидает нового ответа.
 */
const refreshBalances = (queryClient: QueryClient) =>
  act(async () => {
    await queryClient.invalidateQueries({
      queryKey: getGetAccountsByAccountIdBalancesQueryKey(CASH.id),
    });
  });

describe('Итоги счёта в заголовке экрана', () => {
  it('Цифры итогов и запрос: пока ответа нет — прочерки без сообщения; ровно один GET итогов с Authorization; ответ — цифры в русском формате под подписями, отрицательные — красным; после обновления — новые цифры', async () => {
    // Список счетов отвечает сразу; первый запрос итогов висит, пока тест не отпустит ответ;
    // список операций вкладки — пустым; обновления отвечают отрицательными, затем новыми итогами.
    let releaseBalances!: (response: Response) => void;
    const fetchMock = stubFetch(accountsResponse([CASH]));
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          releaseBalances = resolve;
        }),
    );
    fetchMock.mockResolvedValueOnce(operationsResponse([]));
    fetchMock.mockResolvedValueOnce(balancesResponse());
    fetchMock.mockResolvedValueOnce(balancesResponse('-150.10', '-740.30'));
    const { queryClient } = renderAccountScreen(CASH.id);

    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();

    // Ответ ещё не получен: прочерк на месте обеих цифр, сообщения об ошибке нет; запрос
    // итогов отправлен ровно один раз — с заголовком Authorization.
    expect(valueUnder(BALANCE_LABEL).textContent).toBe(BALANCE_PLACEHOLDER);
    expect(valueUnder(PROJECTED_LABEL).textContent).toBe(BALANCE_PLACEHOLDER);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(balanceCalls(fetchMock)).toEqual([`GET ${BALANCES}`]));
    expect(authorizationOf(requestsTo(fetchMock, BALANCES)[0]?.[1])).toMatch(/^Bearer \S+$/);

    // Положительные итоги: цифры под своими подписями, обычным цветом.
    await act(async () => {
      releaseBalances(balancesResponse('12345.67', '23456.78'));
    });
    await waitFor(() =>
      expect(valueUnder(BALANCE_LABEL).textContent).toBe(formatMoney('12345.67')),
    );
    expect(valueUnder(PROJECTED_LABEL).textContent).toBe(formatMoney('23456.78'));
    expect(valueUnder(BALANCE_LABEL)).toHaveClass('account-balance__value');
    expect(valueUnder(BALANCE_LABEL)).not.toHaveClass('account-balance__value--negative');
    expect(valueUnder(PROJECTED_LABEL)).not.toHaveClass('account-balance__value--negative');

    // Отрицательный итог — со знаком «−» (его ставит `formatMoney`) и классом красного цвета.
    await refreshBalances(queryClient);
    await waitFor(() => expect(valueUnder(BALANCE_LABEL).textContent).toBe(formatMoney('-50.10')));
    expect(valueUnder(BALANCE_LABEL)).toHaveClass('account-balance__value--negative');
    expect(valueUnder(PROJECTED_LABEL).textContent).toBe(formatMoney('-640.30'));
    expect(valueUnder(PROJECTED_LABEL)).toHaveClass('account-balance__value--negative');

    // Обновление — цифры нового ответа.
    await refreshBalances(queryClient);
    await waitFor(() => expect(valueUnder(BALANCE_LABEL).textContent).toBe(formatMoney('-150.10')));
    expect(valueUnder(PROJECTED_LABEL).textContent).toBe(formatMoney('-740.30'));
    expect(balanceCalls(fetchMock)).toEqual([
      `GET ${BALANCES}`,
      `GET ${BALANCES}`,
      `GET ${BALANCES}`,
    ]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    expect(englishAssistiveText(document.body)).toEqual([]);
  });

  it('Ошибка итогов и повтор: 502 с пустым телом — «Не удалось связаться с сервером. Попробуйте позже.» и «Повторить»; после нажатия — один новый запрос и цифры; ответ 200 с пустым телом — «Не удалось прочитать ответ сервера. Попробуйте позже.» и «Повторить»', async () => {
    const fetchMock = stubFetch(
      accountsResponse([CASH]),
      emptyResponse(502),
      operationsResponse([]),
      balancesResponse(),
      emptyResponse(200),
    );
    const { queryClient } = renderAccountScreen(CASH.id);

    // Сбой первого запроса: общее сообщение и «Повторить», технических строк нет.
    const failureAlert = await screen.findByRole('alert');
    expect(failureAlert).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    const retryButton = within(failureAlert).getByRole('button', { name: RETRY_LABEL });
    expect(document.body.textContent).not.toMatch(/Bad Gateway|502/);

    // Повтор: один новый запрос, уведомление ушло, показаны цифры.
    await userEvent.setup().click(retryButton);
    await waitFor(() => expect(valueUnder(BALANCE_LABEL).textContent).toBe(formatMoney('-50.10')));
    expect(valueUnder(PROJECTED_LABEL).textContent).toBe(formatMoney('-640.30'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(balanceCalls(fetchMock)).toEqual([`GET ${BALANCES}`, `GET ${BALANCES}`]);

    // Обновление: ответ не по контракту — сообщение о нечитаемом ответе и «Повторить»;
    // экран на месте.
    await refreshBalances(queryClient);
    const unreadableAlert = await screen.findByRole('alert');
    expect(unreadableAlert).toHaveTextContent(UNEXPECTED_RESPONSE_MESSAGE);
    expect(within(unreadableAlert).getByRole('button', { name: RETRY_LABEL })).toBeInTheDocument();
    expect(screen.queryByText(SERVER_UNREACHABLE_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();

    expect(englishAssistiveText(document.body)).toEqual([]);
  });
});
