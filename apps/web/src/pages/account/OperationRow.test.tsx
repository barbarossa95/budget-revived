import { screen, within } from '@testing-library/react';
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
import { NO_DESCRIPTION_LABEL, OPEN_OPERATION_PREFIX } from './messages';
import { formatMoney, signedAmount } from './money';
import { OperationRow } from './OperationRow';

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

/** Доступное имя кнопки изменения начинается со скрытого префикса «Изменить операцию.». */
const startsWithOpenOperation = (accessibleName: string): boolean =>
  accessibleName.trim().startsWith(OPEN_OPERATION_PREFIX.trim());

const part = (row: HTMLElement, className: string): string => {
  const text = row.querySelector(`.${className}`)?.textContent;
  if (text === undefined || text === null) {
    throw new Error(`В строке нет элемента .${className}`);
  }
  return text;
};

describe('Строка операции', () => {
  it('Строка операции: расход — сумма со знаком «−» классом --expense, «Продукты» и «20 декабря 2026»; доход без описания — сумма со знаком «+» классом --income и «Без описания»; кандидат — «без даты»; кнопка изменения с именем «Изменить операцию. …» и классом цели нажатия вызывает изменение; описание из 255 символов показано целиком; кнопки перехода — только вперёд: у купленных операций их нет, у кандидата «В запланировано», у запланированной «В куплено», с классом цели нажатия', async () => {
    const onEdit = vi.fn<(operation: OperationResponse, trigger: HTMLElement) => void>();
    const onTransition =
      vi.fn<(operation: OperationResponse, to: OperationTransitionRequest['to']) => void>();
    renderApp(
      <ul className="operation-list">
        <OperationRow operation={GROCERIES} onEdit={onEdit} onTransition={onTransition} />
        <OperationRow operation={NO_DESCRIPTION} onEdit={onEdit} onTransition={onTransition} />
        <OperationRow operation={TV} onEdit={onEdit} onTransition={onTransition} />
        <OperationRow operation={REPAIR} onEdit={onEdit} onTransition={onTransition} />
        <OperationRow
          operation={LONG_DESCRIPTION_OPERATION}
          onEdit={onEdit}
          onTransition={onTransition}
        />
        <OperationRow
          operation={UNDESCRIBED_CANDIDATE}
          onEdit={onEdit}
          onTransition={onTransition}
        />
      </ul>,
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    const [expense, income, candidate, planned, long, undescribed] =
      screen.getAllByRole('listitem');

    // Расход с описанием и датой: сумма — ожидаемой строкой из `money.ts` (не литералом),
    // красный цвет — классом расхода; дата словами, без суффикса «г.».
    const expenseAmount = expense.querySelector('.operation-row__amount');
    expect(part(expense, 'operation-row__amount')).toBe(signedAmount(GROCERIES));
    expect(expenseAmount).toHaveClass('operation-row__amount--expense');
    expect(expenseAmount).not.toHaveClass('operation-row__amount--income');
    expect(part(expense, 'operation-row__description')).toBe('Продукты');
    expect(part(expense, 'operation-row__date')).toBe('20 декабря 2026');

    // Доход без описания: сумма со знаком «+», зелёный цвет — классом дохода.
    const incomeAmount = income.querySelector('.operation-row__amount');
    expect(part(income, 'operation-row__amount')).toBe(signedAmount(NO_DESCRIPTION));
    expect(incomeAmount).toHaveClass('operation-row__amount--income');
    expect(incomeAmount).not.toHaveClass('operation-row__amount--expense');
    expect(part(income, 'operation-row__description')).toBe(NO_DESCRIPTION_LABEL);

    // Кандидат без даты.
    expect(part(candidate, 'operation-row__description')).toBe('Телевизор');
    expect(part(candidate, 'operation-row__date')).toBe(NO_DATE_LABEL);

    // Кнопка изменения: имя начинается с префикса, класс цели нажатия; нажатие передаёт
    // операцию и саму кнопку строки.
    const editButton = within(expense).getByRole('button', { name: startsWithOpenOperation });
    expect(editButton).toHaveClass('operation-row__open');
    await userEvent.setup().click(editButton);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith(GROCERIES, editButton);

    // Описание из 255 символов показано целиком; переносится внутри кнопки — сам перенос
    // подтверждается чтением CSS (макета в jsdom нет).
    expect(part(long, 'operation-row__description')).toBe(LONG_DESCRIPTION);
    const openRule = cssRule(shellCss(), '.operation-row__open');
    expect(openRule).not.toBe('');
    expect(openRule).toMatch(/min-width:\s*0/);
    expect(openRule).toMatch(/overflow-wrap:\s*anywhere/);
    expect(pixels(openRule, 'min-height')).toBeGreaterThanOrEqual(44);

    // Кнопки перехода — только вперёд и по группе строки: у купленных операций кнопки нет,
    // у кандидата — «В запланировано» (без «В куплено»), у запланированной — «В куплено»
    // (без «В запланировано»). Обратных кнопок нет ни в одной группе.
    const toPlanned = within(candidate).getByRole('button', { name: /^В запланировано/ });
    expect(toPlanned).toHaveAccessibleName(`${transitionLabel('planned')} «Телевизор»`);
    const toPurchased = within(planned).getByRole('button', { name: /^В куплено/ });
    expect(toPurchased).toHaveAccessibleName(`${transitionLabel('purchased')} «Ремонт»`);
    for (const purchased of [expense, income, long]) {
      expect(
        within(purchased).queryByRole('button', { name: /^В (запланировано|куплено)/ }),
      ).toBeNull();
    }
    // Без описания имя кнопки называет сумму без знака.
    expect(
      within(undescribed).getByRole('button', { name: /^В запланировано/ }),
    ).toHaveAccessibleName(`${transitionLabel('planned')} «${formatMoney(TV.amount)}»`);

    // Класс цели нажатия и его правило — не менее 44 px (чтением CSS); нажатие передаёт
    // операцию и цель перехода.
    expect(toPlanned).toHaveClass('operation-row__action');
    expect(toPurchased).toHaveClass('operation-row__action');
    const actionRule = cssRule(shellCss(), '.operation-row__action');
    expect(pixels(actionRule, 'min-height')).toBeGreaterThanOrEqual(44);
    await userEvent.setup().click(toPurchased);
    expect(onTransition).toHaveBeenCalledTimes(1);
    expect(onTransition).toHaveBeenCalledWith(REPAIR, 'purchased');

    expect(englishAssistiveText(document.body)).toEqual([]);
  });
});
