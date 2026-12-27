import { Route, Routes } from 'react-router';

import { AccountPage } from '../pages/account/AccountPage';
import { AccountsPage } from '../pages/AccountsPage';
import { HomePage } from '../pages/HomePage';
import { JoinPage } from '../pages/join/JoinPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { RequireAuth } from './auth/RequireAuth';
import { AppShell } from './AppShell';

/**
 * Маршруты приложения в декларативном режиме. Защита — макет без адреса снаружи оболочки:
 * все экраны приложения (включая 404) открываются только вошедшему, а экран входа
 * показывается по тому же адресу, что был запрошен, — поэтому ссылка-приглашение
 * `/join/<token>` переживает вход.
 */
export function App() {
  return (
    <Routes>
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="accounts" element={<AccountsPage />} />
          <Route path="accounts/:accountId" element={<AccountPage />} />
          <Route path="join/:token" element={<JoinPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
