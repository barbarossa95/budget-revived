import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import {
  ALL_ACCOUNTS,
  CASH,
  FAMILY,
  accountsResponse,
  renderAccountApp,
  row,
} from '../test/accounts';
import { cssRule, pixels, readFile } from '../test/css';
import { BALANCES_PATH, balancesResponse } from '../test/operations';

// Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
const stylesUrl = '../app/styles.css';
const shellCss = (): string => readFile(new URL(stylesUrl, import.meta.url));

/**
 * Заглушка сети по адресу запроса: список счетов и итоги счёта «Семейный» отвечают на каждый
 * запрос; прочие адреса — сетевой сбой (как у заглушки по умолчанию).
 */
const stubNetwork = (): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation((url) => {
      const path = String(url);
      if (path === '/api/accounts') return Promise.resolve(accountsResponse(ALL_ACCOUNTS));
      if (path === BALANCES_PATH(FAMILY.id)) return Promise.resolve(balancesResponse());
      return Promise.reject(new TypeError('Failed to fetch'));
    }),
  );
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Вход на экран счёта из списка счетов', () => {
  it('Имя счёта ведёт на экран счёта', async () => {
    stubNetwork();
    renderAccountApp();
    await screen.findByText('Карта');

    // Имя счёта каждой роли — ссылка с доступным именем «Открыть счёт «…»» на адрес экрана
    // счёта; класс имени остаётся на самой ссылке (по нему имя находят стили и тесты).
    for (const account of [CASH, FAMILY]) {
      const link = within(row(account.name)).getByRole('link', {
        name: `Открыть счёт «${account.name}»`,
      });
      expect(link).toHaveClass('accounts-row__name');
      expect(link).toHaveAttribute('href', `/accounts/${account.id}`);
    }

    // Действия строки владельца на месте.
    const cash = row(CASH.name);
    for (const name of [
      'Переименовать счёт «Наличные»',
      'Удалить счёт «Наличные»',
      'Участники счёта «Наличные»',
    ]) {
      expect(within(cash).getByRole('button', { name })).toBeInTheDocument();
    }

    // Нажатие имени общего счёта открывает экран этого счёта.
    const familyLink = within(row(FAMILY.name)).getByRole('link', {
      name: `Открыть счёт «${FAMILY.name}»`,
    });
    await userEvent.setup().click(familyLink);

    expect(screen.getByRole('status', { name: 'Текущий адрес' })).toHaveTextContent(
      `/accounts/${FAMILY.id}`,
    );
    expect(await screen.findByRole('heading', { level: 1, name: FAMILY.name })).toBeInTheDocument();

    // Область нажатия имени — не ниже 44 px по высоте. Макета в jsdom нет, поэтому размер
    // подтверждается чтением CSS: строка текста плюс два отступа.
    const rule = cssRule(shellCss(), '.accounts-row__name');
    expect(rule).toMatch(/padding-block:\s*10px/);
    expect(rule).toMatch(/margin-block:\s*-10px/);
    expect(pixels(rule, 'line-height') + 2 * pixels(rule, 'padding-block')).toBeGreaterThanOrEqual(
      44,
    );
  });
});
