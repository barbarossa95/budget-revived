import { Outlet } from 'react-router';

import { getErrorMessage } from '../../shared/api/errors';
import { useAuth } from './AuthProvider';
import { AuthSplash, LoginFailure } from './AuthScreens';
import { LoginScreen } from './LoginScreen';

/**
 * Защита маршрутов: элемент макета без собственного адреса снаружи оболочки.
 *
 * Вошедшему открывает запрошенный экран (`<Outlet/>`) — адрес во время входа не меняется,
 * поэтому глубокие ссылки переживают вход. Остальным показывает один из экранов входа
 * на весь экран, без оболочки и навигации: сплэш, пока проверяется сессия; отказ проверки
 * с «Повторить»; экран входа — без токена. Запрос на вход не отправляется без действия
 * пользователя. Ошибка фоновой перепроверки `/api/me` при подтверждённой сессии экран
 * не меняет (статус остаётся `authenticated`).
 */
export function RequireAuth() {
  const auth = useAuth();
  const { status } = auth;

  if (status === 'authenticated') return <Outlet />;
  if (status === 'authenticating') return <AuthSplash />;
  if (status === 'unverified') {
    // Токен есть, пользователь не получен: повтор — снова проверка сессии, а не вход.
    return <LoginFailure message={getErrorMessage(auth.error)} onRetry={auth.retry} />;
  }
  return <LoginScreen />;
}
