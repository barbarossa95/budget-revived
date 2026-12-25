import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router';

import { App } from '../../app/App';
import { CASH, FAMILY, accountsResponse } from '../../test/accounts';
import { englishAssistiveText } from '../../test/a11y';
import {
  BALANCES_PATH,
  OPERATIONS_PATH,
  balancesResponse,
  operationsResponse,
} from '../../test/operations';
import { renderApp } from '../../test/render';
import { ACCOUNTS_TITLE } from '../accounts/messages';

/** Показывает текущий адрес тестового роутера — путь вместе с параметром группы. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname + location.search}</output>;
}

/** Кнопка-щуп: шаг назад в истории тестового роутера. */
function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => void navigate(-1)}>Назад</button>;
}

const LIST_PATH = '/accounts';
const CASH_PATH = `/accounts/${CASH.id}`;

/**
 * Заглушка сети: список счетов отвечает на каждый запрос (история теста начинается
 * в разделе «Счета»), итоги и операции счёта «Наличные» — ответами по контракту.
 */
const stubNetwork = (): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation((url) => {
      const path = String(url);
      if (path === '/api/accounts') return Promise.resolve(accountsResponse([CASH, FAMILY]));
      if (path === BALANCES_PATH(CASH.id)) return Promise.resolve(balancesResponse());
      if (path.startsWith(OPERATIONS_PATH(CASH.id))) {
        return Promise.resolve(operationsResponse([]));
      }
      return Promise.reject(new TypeError('Failed to fetch'));
    }),
  );
};

/** Настоящее приложение с сессией и щупами; открыта последняя запись истории. */
const renderWithHistory = (entries: string[]) =>
  renderApp(
    <>
      <App />
      <LocationProbe />
      <BackButton />
    </>,
    { initialEntries: entries, signedIn: true },
  );

/** Текущий адрес — целиком: путь и параметр группы. */
const currentAddress = () => screen.getByRole('status', { name: 'Текущий адрес' }).textContent;

const tablist = () => screen.getByRole('tablist', { name: 'Группы операций' });
const tab = (name: string) => within(tablist()).getByRole('tab', { name });

describe('Вкладки групп операций на экране счёта', () => {
  it('Вкладки групп и адрес: без параметра — три вкладки в порядке «Куплено», «Запланировано», «Кандидат», активна «Куплено»; переключение заменяет адрес, а шаг назад ведёт к списку счетов; прямая ссылка открывает свою вкладку, негодное значение — «Куплено»', async () => {
    stubNetwork();
    const user = userEvent.setup();
    // История: раздел «Счета» → экран счёта. Переключение вкладки заменяет запись истории,
    // поэтому шаг назад должен вернуть к списку счетов, а не к прежней вкладке.
    const opened = renderWithHistory([LIST_PATH, CASH_PATH]);

    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();

    // Без параметра группы: три вкладки в порядке «Куплено», «Запланировано», «Кандидат»
    // внутри списка вкладок, активна «Куплено»; панель названа активной вкладкой.
    expect(
      within(tablist())
        .getAllByRole('tab')
        .map((item) => item.textContent),
    ).toEqual(['Куплено', 'Запланировано', 'Кандидат']);
    expect(tab('Куплено')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Запланировано')).toHaveAttribute('aria-selected', 'false');
    expect(tab('Кандидат')).toHaveAttribute('aria-selected', 'false');
    expect(currentAddress()).toBe(CASH_PATH);
    const panel = screen.getByRole('tabpanel', { name: 'Куплено' });
    expect(panel).toHaveAttribute('id', 'operations-panel');
    expect(panel).toHaveAttribute('aria-labelledby', 'operation-tab-purchased');
    for (const item of within(tablist()).getAllByRole('tab')) {
      expect(item).toHaveAttribute('aria-controls', 'operations-panel');
      expect(item).toHaveClass('group-tabs__tab');
    }

    // Переключение: «Запланировано», затем «Кандидат» — адрес с параметром группы,
    // выбрана «Кандидат», панель названа ею.
    await user.click(tab('Запланировано'));
    expect(currentAddress()).toBe(`${CASH_PATH}?group=planned`);
    expect(tab('Запланировано')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Куплено')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel', { name: 'Запланировано' })).toHaveAttribute(
      'aria-labelledby',
      'operation-tab-planned',
    );

    await user.click(tab('Кандидат'));
    expect(currentAddress()).toBe(`${CASH_PATH}?group=candidate`);
    expect(tab('Кандидат')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Запланировано')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel', { name: 'Кандидат' })).toHaveAttribute(
      'aria-labelledby',
      'operation-tab-candidate',
    );

    // Шаг назад — к списку счетов, а не к прежней вкладке: нажатия заменяли запись истории.
    await user.click(screen.getByRole('button', { name: 'Назад' }));
    expect(currentAddress()).toBe(LIST_PATH);
    expect(
      await screen.findByRole('heading', { level: 1, name: ACCOUNTS_TITLE }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    // Прямая ссылка на вкладку.
    opened.unmount();
    const linked = renderWithHistory([`${CASH_PATH}?group=planned`]);
    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();
    expect(tab('Запланировано')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Куплено')).toHaveAttribute('aria-selected', 'false');

    // Негодное значение параметра — «Куплено».
    linked.unmount();
    renderWithHistory([`${CASH_PATH}?group=done`]);
    expect(await screen.findByRole('heading', { level: 1, name: CASH.name })).toBeInTheDocument();
    expect(tab('Куплено')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Запланировано')).toHaveAttribute('aria-selected', 'false');

    expect(englishAssistiveText(document.body)).toEqual([]);
  });
});
