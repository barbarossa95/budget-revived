import { screen } from '@testing-library/react';
import { useLocation } from 'react-router';

import { App } from '../app/App';
import type { AccountResponse } from '../shared/api/generated/model';
import { AccountsPage } from '../pages/AccountsPage';

import { jsonResponse } from './auth';
import { renderApp } from './render';

/*
 * Фикстуры и помощники раздела «Счета». Типы — только сгенерированные: рукописных
 * типов данных API в тестах нет.
 */

/** Счёт владельца «Наличные». */
export const CASH: AccountResponse = {
  id: '0b4f1a2e-6c3d-4e5f-8a7b-9c0d1e2f3a4b',
  name: 'Наличные',
  role: 'owner',
  created_at: '2026-12-01T10:00:00Z',
};

/** Счёт владельца «Карта» — создан позже «Наличных». */
export const CARD: AccountResponse = {
  id: '7d2e9f10-3a4b-4c5d-8e6f-90a1b2c3d4e5',
  name: 'Карта',
  role: 'owner',
  created_at: '2026-12-02T10:00:00Z',
};

/** Общий счёт «Семейный» — пользователь в нём участник (появится в `account-sharing-be`). */
export const FAMILY: AccountResponse = {
  id: 'c8e1d2c3-b4a5-4968-8777-665544332211',
  name: 'Семейный',
  role: 'member',
  created_at: '2026-12-03T10:00:00Z',
};

/** Два счёта владельца в порядке ответа сервера (по времени создания). */
export const OWNER_ACCOUNTS: AccountResponse[] = [CASH, CARD];

/** Все три счёта. */
export const ALL_ACCOUNTS: AccountResponse[] = [CASH, CARD, FAMILY];

/** Ответ 200 списком счетов. */
export const accountsResponse = (list: AccountResponse[]) => jsonResponse(list, 200);

/** Показывает текущий адрес тестового роутера. */
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Текущий адрес">{location.pathname}</output>;
}

/** Раздел «Счета» через настоящую цепочку провайдеров (без оболочки), с сессией без сети. */
export const renderAccounts = () => renderApp(<AccountsPage />, { signedIn: true });

/** Настоящее приложение на `/accounts` с сессией: раздел внутри оболочки с `main`. */
export const renderAccountApp = () =>
  renderApp(
    <>
      <App />
      <LocationProbe />
    </>,
    { initialEntries: ['/accounts'], signedIn: true },
  );

/** Все строки списка с данным именем счёта (имена не уникальны). */
export const rows = (name: string): HTMLElement[] =>
  screen
    .getAllByText(name, { selector: '.accounts-row__name' })
    .map((element) => element.closest<HTMLElement>('li') as HTMLElement);

/** Строка списка с данным именем счёта. */
export const row = (name: string): HTMLElement => {
  const element = rows(name)[0];
  if (element === undefined || element === null) {
    throw new Error(`Нет строки счёта «${name}»`);
  }
  return element;
};

/**
 * Настоящая ловушка фокуса antd (`useLockFocus`) в jsdom — вместо ручной имитации.
 *
 * В браузере ловушка включается, пока окно открыто: каждое событие `focusin` вне окна
 * принудительно возвращает фокус внутрь, а слушатель снимается в том же коммите, в котором
 * окно закрывается, — раньше, чем эффект раздела вернёт фокус. Синхронный `.focus()` в
 * обработчике закрытия (до коммита) ловушка возвращает в окно, и фокус теряется при
 * разрушении содержимого.
 *
 * В jsdom ловушка не включается по двум причинам, которые снимаются подменами на время теста:
 * rc-dialog читает вычисленный `position` обёртки окна до того, как портал присоединён
 * к документу (jsdom не вычисляет стили отсоединённого элемента, браузер — вычисляет),
 * а сама ловушка переносит фокус только на «видимые» элементы (`offsetParent`), которых
 * в jsdom нет. Применять до рендера; снятие — в `finally`.
 */
export const enableFocusTrap = (): (() => void) => {
  const original = window.getComputedStyle;
  const fixedDeclaration = Object.assign(document.createElement('div').style, {
    position: 'fixed',
  });
  const styleSpy = vi
    .spyOn(window, 'getComputedStyle')
    .mockImplementation((element) =>
      element instanceof Element && element.classList.contains('ant-modal-wrap')
        ? fixedDeclaration
        : original.call(window, element),
    );
  const layoutSpy = vi
    .spyOn(HTMLElement.prototype, 'offsetParent', 'get')
    .mockReturnValue(document.body);
  return () => {
    styleSpy.mockRestore();
    layoutSpy.mockRestore();
  };
};
