import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';

import { App } from '../app/App';
import {
  ALL_ACCOUNTS,
  OWNER_ACCOUNTS,
  accountsResponse,
  renderAccountApp,
  row,
} from '../test/accounts';
import { englishAssistiveText } from '../test/a11y';
import { stubFetch } from '../test/auth';
import { renderApp } from '../test/render';

/** Показывает, есть ли у текущей записи истории состояние маршрута. */
function RouteStateProbe() {
  const location = useLocation();
  return (
    <output aria-label="Состояние маршрута">{location.state === null ? 'нет' : 'есть'}</output>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Действие «Участники счёта» в строке счёта', () => {
  it('У «Наличные» действие стоит вместе с переименованием и удалением; у «Семейный» — единственное действие строки', async () => {
    stubFetch(accountsResponse(ALL_ACCOUNTS));
    renderAccountApp();
    await screen.findByText('Карта');

    const cash = row('Наличные');
    const cashActions = within(cash).getAllByRole('button');
    expect(cashActions.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Участники счёта «Наличные»',
      'Переименовать счёт «Наличные»',
      'Удалить счёт «Наличные»',
    ]);
    for (const action of cashActions) expect(action).toHaveClass('accounts-row__action');

    const family = row('Семейный');
    expect(within(family).getAllByRole('button')).toHaveLength(1);
    expect(within(family).getByRole('button', { name: 'Участники счёта «Семейный»' })).toHaveClass(
      'accounts-row__action',
    );
  });
});

describe('Уведомление о присоединении на странице «Счета»', () => {
  it('Открытие /accounts с состоянием маршрута: уведомление с «Закрыть» над списком, запись истории очищена; после «Закрыть» уведомления нет', async () => {
    stubFetch(accountsResponse(OWNER_ACCOUNTS));
    const { container } = renderApp(
      <>
        <App />
        <RouteStateProbe />
      </>,
      {
        initialEntries: [{ pathname: '/accounts', state: { joinedAccount: { name: 'Семейный' } } }],
        signedIn: true,
      },
    );

    const noticeText = 'Вы присоединились к счёту «Семейный»';
    expect(await screen.findByText(noticeText)).toBeInTheDocument();
    const notice = screen.getByText(noticeText).closest('[role="status"]');
    expect(notice).not.toBeNull();
    expect(within(notice as HTMLElement).getByRole('button', { name: 'Закрыть' })).toHaveClass(
      'accounts-dialog__button',
    );
    // Запись истории очищена: перезагрузка и возврат не покажут уведомление повторно.
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Состояние маршрута' })).toHaveTextContent('нет'),
    );
    // Уведомление — над списком.
    const list = container.querySelector('ul.accounts-list');
    expect(list).not.toBeNull();
    expect(
      (notice as HTMLElement).compareDocumentPosition(list!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(englishAssistiveText(container)).toEqual([]);
    expect(screen.getAllByRole('heading')).toHaveLength(1);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Закрыть' }));

    expect(screen.queryByText(noticeText)).not.toBeInTheDocument();
    expect(row('Наличные')).toBeInTheDocument();
    expect(row('Карта')).toBeInTheDocument();
  });
});
