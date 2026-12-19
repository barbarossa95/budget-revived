import { Route, Routes } from 'react-router';

import { AccountsPage } from '../pages/AccountsPage';
import { HomePage } from '../pages/HomePage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { RequireAuth } from './auth/RequireAuth';
import { AppShell } from './AppShell';

/**
 * Маршруты приложения в декларативном режиме. Защита — макет без адреса снаружи оболочки:
 * все экраны приложения (включая 404) открываются только вошедшему, а экран входа
 * показывается по тому же адресу, что был запрошен.
 */
export function App() {
  return (
    <Routes>
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="accounts" element={<AccountsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
