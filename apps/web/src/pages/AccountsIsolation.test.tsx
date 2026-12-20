import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { App } from '../app/App';
import type { TokenResponse, UserResponse } from '../shared/api/generated/model';
import { CASH, accountsResponse } from '../test/accounts';
import { IVAN, jsonResponse, requestedUrls, stubFetch } from '../test/auth';
import { renderApp } from '../test/render';

// Обычный браузер с флагом разработки: вход — формой для разработки, выход — кнопкой «Выйти».
// (Модуль флага — `src/app/env.ts`; подмена та же, что в DevLoginForm.test.tsx.)
vi.mock('../app/env', () => ({ DEV_AUTH_ENABLED: true }));

const DEV = '/api/auth/dev';
const ME = '/api/me';
const LIST = '/api/accounts';

const PYOTR: UserResponse = {
  id: '2f1d0c3b-7a4e-4b5c-8d6e-9f0a1b2c3d4e',
  name: 'Пётр',
  telegram_id: 43,
};

const token = (accessToken: string, user: UserResponse): TokenResponse => ({
  access_token: accessToken,
  expires_in: 604800,
  token_type: 'Bearer',
  user,
});

const banner = () => screen.getByRole('banner');

/** Вход формой для разработки: идентификатор и имя. */
const login = async (
  user: ReturnType<typeof userEvent.setup>,
  telegramId: string,
  name: string,
) => {
  await user.type(screen.getByRole('spinbutton', { name: 'Идентификатор Telegram' }), telegramId);
  await user.type(screen.getByRole('textbox', { name: 'Имя' }), name);
  await user.click(screen.getByRole('button', { name: 'Войти' }));
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Счета не переходят к другому пользователю', () => {
  it('Другой пользователь: после выхода и входа другого пользователя показаны только его счета; имени счёта прежнего пользователя после выхода на экране не было', async () => {
    // Вход идентификатором 42 (счёт «Наличные»), затем — идентификатором 43 (счетов нет).
    const fetchMock = stubFetch(
      jsonResponse(token('t1', IVAN), 200),
      jsonResponse(IVAN, 200),
      accountsResponse([CASH]),
      jsonResponse(token('t2', PYOTR), 200),
      jsonResponse(PYOTR, 200),
      accountsResponse([]),
    );
    renderApp(<App />, { initialEntries: ['/accounts'] });
    expect(await screen.findByText('Вход для разработки')).toBeInTheDocument();

    const user = userEvent.setup();
    await login(user, '42', 'Иван Петров');

    // Первый пользователь: его счёт в списке.
    expect(await screen.findByText(CASH.name)).toBeInTheDocument();
    expect(within(banner()).getByText('Иван Петров')).toBeInTheDocument();

    await user.click(within(banner()).getByRole('button', { name: 'Выйти' }));
    expect(screen.queryByText(CASH.name)).not.toBeInTheDocument();

    await login(user, '43', 'Пётр');
    expect(screen.queryByText(CASH.name)).not.toBeInTheDocument();

    // Второй пользователь: раздел показывает только его счета — пустое состояние.
    expect(await screen.findByText('Счетов пока нет.')).toBeInTheDocument();
    expect(within(banner()).getByText('Пётр')).toHaveAttribute('title', 'Пётр');
    expect(screen.queryByText(CASH.name)).not.toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(requestedUrls(fetchMock)).toEqual([DEV, ME, LIST, DEV, ME, LIST]);
  });
});
