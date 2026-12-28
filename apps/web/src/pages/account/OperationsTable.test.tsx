import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type {
  OperationResponse,
  OperationTransitionRequest,
} from '../../shared/api/generated/model';
import { englishAssistiveText } from '../../test/a11y';
import { cssRule, pixels, readFile } from '../../test/css';
import { GROCERIES, NO_DESCRIPTION, REPAIR, TV } from '../../test/operations';
import { renderApp } from '../../test/render';
import { NO_DATE_LABEL } from './operationDates';
import { transitionLabel } from './operationGroups';
import { NO_DESCRIPTION_LABEL } from './messages';
import { formatMoney, signedAmount } from './money';
import { OperationsTable } from './OperationsTable';

/*
 * Ожидаемая сумма — `signedAmount` из `money.ts`, а не литерал: неразрывный пробел и
 * типографский минус в исходнике неразличимы для глаза. Дата — буквальной строкой.
 */

// Путь — через переменную: литерал в `new URL('…', import.meta.url)` Vite превращает в адрес ресурса.
const stylesUrl = '../../app/styles.css';
const shellCss = (): string => readFile(new URL(stylesUrl, import.meta.url));

/** Описание из 255 символов — предел контракта: показывается целиком. */
const LONG_DESCRIPTION = 'О'.repeat(255);
const LONG_DESCRIPTION_OPERATION: OperationResponse = {
  ...GROCERIES,
  id: 'c3f4a5b6-c7d8-4e9f-8a0b-2c3d4e5f6a7b',
  description: LONG_DESCRIPTION,
};

/** Кандидат без описания: доступное имя кнопки перехода называет сумму без знака. */
const UNDESCRIBED_CANDIDATE: OperationResponse = {
  ...TV,
  id: 'd4a5b6c7-d8e9-4f0a-8b1c-2d3e4f5a6b8c',
  description: null,
};

/** Крупный расход с тысячным разрядом в сумме. */
const BIG_GROCERIES: OperationResponse = {
  ...GROCERIES,
  id: 'e5b6c7d8-e9f0-4a1b-8c2d-3e4f5a6b7c8d',
  amount: '1234.56',
};

const OPERATIONS = [
  GROCERIES,
  NO_DESCRIPTION,
  TV,
  REPAIR,
  LONG_DESCRIPTION_OPERATION,
  UNDESCRIBED_CANDIDATE,
  BIG_GROCERIES,
];

interface SetupOptions {
  operations?: OperationResponse[];
  isTransitionPending?: (operation: OperationResponse) => boolean;
  transitionsBlocked?: boolean;
}

const setup = ({
  operations = OPERATIONS,
  isTransitionPending,
  transitionsBlocked,
}: SetupOptions = {}) => {
  const onEdit = vi.fn<(operation: OperationResponse, trigger: HTMLElement) => void>();
  const onTransition =
    vi.fn<(operation: OperationResponse, to: OperationTransitionRequest['to']) => void>();
  renderApp(
    <OperationsTable
      operations={operations}
      onEdit={onEdit}
      onTransition={onTransition}
      isTransitionPending={isTransitionPending}
      transitionsBlocked={transitionsBlocked}
    />,
  );
  const table = screen.getByRole('table');
  const rows = within(table).getAllByRole('row');
  return { onEdit, onTransition, table, rows };
};

describe('Таблица операций', () => {
  it('Роли таблицы, заголовки «Сумма», «Описание», «Дата», «Действие» по порядку; ячейки суммы, описания и даты; длинное описание целиком; английских подписей нет', () => {
    const { rows } = setup();

    // строка заголовков и семь строк операций.
    expect(rows).toHaveLength(8);
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Сумма',
      'Описание',
      'Дата',
      'Действие',
    ]);

    const [, expense, income, candidate, , long, , big] = rows;

    // Расход с описанием и датой: сумма ожидаемой строкой из `money.ts`, красный цвет —
    // классом расхода; дата словами, без суффикса «г.». Ячеек — по одной на столбец.
    const expenseCells = within(expense).getAllByRole('cell');
    expect(expenseCells).toHaveLength(4);
    expect(expenseCells[0].textContent).toBe(signedAmount(GROCERIES));
    const expenseAmount = expenseCells[0].querySelector('.operations-table__amount');
    expect(expenseAmount).toHaveClass('operations-table__amount--expense');
    expect(expenseAmount).not.toHaveClass('operations-table__amount--income');
    expect(expenseCells[1].textContent).toBe('Продукты');
    expect(expenseCells[2].textContent).toBe('20 декабря 2026');
    expect(expenseCells[3].textContent).toBe('');

    // Доход без описания: сумма со знаком «+», зелёный цвет — классом дохода,
    // «Без описания» с приглушённым классом.
    const incomeCells = within(income).getAllByRole('cell');
    expect(incomeCells[0].textContent).toBe(signedAmount(NO_DESCRIPTION));
    const incomeAmount = incomeCells[0].querySelector('.operations-table__amount');
    expect(incomeAmount).toHaveClass('operations-table__amount--income');
    expect(incomeAmount).not.toHaveClass('operations-table__amount--expense');
    expect(incomeCells[1].textContent).toBe(NO_DESCRIPTION_LABEL);
    expect(incomeCells[1].querySelector('.operations-table__description')).toHaveClass(
      'operations-table__description--empty',
    );

    // Кандидат без даты.
    const candidateCells = within(candidate).getAllByRole('cell');
    expect(candidateCells[1].textContent).toBe('Телевизор');
    expect(candidateCells[2].textContent).toBe(NO_DATE_LABEL);

    // Крупная сумма с тысячным разрядом.
    expect(within(big).getAllByRole('cell')[0].textContent).toBe(signedAmount(BIG_GROCERIES));

    // Описание из 255 символов показано целиком; перенос внутри ячейки подтверждается
    // чтением CSS в отдельной задаче стилей (макета в jsdom нет).
    expect(within(long).getAllByRole('cell')[1].textContent).toBe(LONG_DESCRIPTION);

    expect(englishAssistiveText(document.body)).toEqual([]);
  });

  it('Нажатие строки вызывает изменение операции с самой строкой: класс строки и tabindex="0"', async () => {
    const { onEdit, rows } = setup();
    const expense = rows[1];
    expect(expense.tagName).toBe('TR');
    expect(expense).toHaveClass('operations-table__row');
    expect(expense).toHaveAttribute('tabindex', '0');

    await userEvent.setup().click(expense);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith(GROCERIES, expense);
  });

  it('Таб ставит фокус на строку, Enter открывает изменение операции', async () => {
    const { onEdit, rows } = setup({ operations: [GROCERIES] });
    const row = rows[1];
    const user = userEvent.setup();

    await user.tab();
    expect(row).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith(GROCERIES, row);
  });

  it('Таб ставит фокус на строку, Space открывает изменение операции', async () => {
    const { onEdit, rows } = setup({ operations: [GROCERIES] });
    const row = rows[1];
    const user = userEvent.setup();

    await user.tab();
    expect(row).toHaveFocus();
    await user.keyboard(' ');

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith(GROCERIES, row);
  });

  it('Space на строке отменяет действие по умолчанию (прокрутку страницы)', () => {
    const { onEdit, rows } = setup({ operations: [GROCERIES] });
    const row = rows[1];

    expect(fireEvent.keyDown(row, { key: ' ' })).toBe(false);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith(GROCERIES, row);
  });

  it('Кнопки перехода — только вперёд, с доступным именем по операции; их нажатие не открывает изменение', async () => {
    const { onEdit, onTransition, rows } = setup();
    const [, expense, income, candidate, planned, long, undescribed, big] = rows;

    const toPlanned = within(candidate).getByRole('button', { name: /^В запланировано/ });
    expect(toPlanned).toHaveAccessibleName(`${transitionLabel('planned')} «Телевизор»`);
    expect(toPlanned).toHaveClass('operations-table__action');
    expect(within(candidate).queryByRole('button', { name: /^В куплено/ })).toBeNull();

    const toPurchased = within(planned).getByRole('button', { name: /^В куплено/ });
    expect(toPurchased).toHaveAccessibleName(`${transitionLabel('purchased')} «Ремонт»`);
    expect(toPurchased).toHaveClass('operations-table__action');
    expect(within(planned).queryByRole('button', { name: /^В запланировано/ })).toBeNull();

    // У купленных операций кнопки перехода нет.
    for (const purchased of [expense, income, long, big]) {
      expect(within(purchased).queryByRole('button')).toBeNull();
    }

    // Без описания имя кнопки называет сумму без знака.
    expect(
      within(undescribed).getByRole('button', { name: /^В запланировано/ }),
    ).toHaveAccessibleName(`${transitionLabel('planned')} «${formatMoney(TV.amount)}»`);

    const user = userEvent.setup();
    await user.click(toPurchased);
    expect(onTransition).toHaveBeenCalledTimes(1);
    expect(onTransition).toHaveBeenCalledWith(REPAIR, 'purchased');
    expect(onEdit).not.toHaveBeenCalled();

    await user.click(toPlanned);
    expect(onTransition).toHaveBeenCalledTimes(2);
    expect(onTransition).toHaveBeenLastCalledWith(TV, 'planned');
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('Переход операции в полёте: её кнопка недоступна и с индикатором, кнопки других строк активны', () => {
    const { rows } = setup({ isTransitionPending: (operation) => operation.id === REPAIR.id });
    const [, , , candidate, planned] = rows;

    const toPurchased = within(planned).getByRole('button', { name: /^В куплено/ });
    expect(toPurchased).toBeDisabled();
    expect(toPurchased).toHaveClass('ant-btn-loading');
    expect(within(candidate).getByRole('button', { name: /^В запланировано/ })).toBeEnabled();
  });

  it('Переход другой операции в полёте: недоступны кнопки всех строк', () => {
    const { rows } = setup({ transitionsBlocked: true });
    const [, , , candidate, planned] = rows;

    const toPlanned = within(candidate).getByRole('button', { name: /^В запланировано/ });
    const toPurchased = within(planned).getByRole('button', { name: /^В куплено/ });
    expect(toPlanned).toBeDisabled();
    expect(toPurchased).toBeDisabled();
    expect(toPurchased).not.toHaveClass('ant-btn-loading');
  });

  it('Стили: цели нажатия 44 px, перенос в ячейках, фиксированных ширин больше 320 px нет', () => {
    const css = shellCss();

    // Строка таблицы: в табличной раскладке `height` ведёт себя как минимальная высота.
    const rowRule = cssRule(css, '.operations-table__row');
    expect(rowRule).not.toBe('');
    expect(rowRule).toMatch(/cursor:\s*pointer/);
    expect(pixels(rowRule, 'height')).toBeGreaterThanOrEqual(44);

    // Кнопка перехода — обычный элемент, `min-height` работает.
    const actionRule = cssRule(css, '.operations-table__action');
    expect(actionRule).not.toBe('');
    expect(pixels(actionRule, 'min-height')).toBeGreaterThanOrEqual(44);

    // Длинное описание и крупная сумма переносятся внутри ячейки.
    const cellRule = cssRule(css, '.operations-table .ant-table-cell');
    expect(cellRule).not.toBe('');
    expect(cellRule).toMatch(/overflow-wrap:\s*anywhere/);

    // Фиксированных ширин больше 320 px нет: матчатся только свойства ширины в px
    // (не отступы, не проценты и не медиазапросы в скобках).
    expect(css).not.toMatch(
      /(?<![(\w-])(?:width|min-width|max-width):\s*(?:3[2-9]\d|[4-9]\d{2,}|\d{4,})px/,
    );
  });
});
