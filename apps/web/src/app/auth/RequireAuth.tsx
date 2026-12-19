import { Outlet } from 'react-router';

import { getErrorMessage } from '../../shared/api/errors';
import { DEV_AUTH_ENABLED } from '../env';
import { useAuth } from './AuthProvider';
import { AuthSplash, LoginFailure, SignedOut, TelegramRequired } from './AuthScreens';
import { DevLoginForm } from './DevLoginForm';
import { getLoginFailureMessage } from './messages';

/**
 * Защита маршрутов: элемент макета без собственного адреса снаружи оболочки.
 *
 * Вошедшему открывает запрошенный экран (`<Outlet/>`) — адрес во время входа не меняется,
 * поэтому глубокие ссылки переживают вход. Остальным показывает один из экранов входа
 * на весь экран, без оболочки и навигации. Ошибка фоновой перепроверки `/api/me` при
 * подтверждённой сессии экран не меняет (статус остаётся `authenticated`).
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

  // Токена нет. Вне Telegram — форма для разработки (только с флагом сборки) или подсказка.
  if (auth.initData === null) {
    return DEV_AUTH_ENABLED ? <DevLoginForm /> : <TelegramRequired />;
  }
  // В Telegram: отказ входа и аннулирование сессии — «Не удалось войти» с повтором входа;
  // после «Выйти» — экран «Вход» (автоматический вход заблокирован до конца запуска).
  if (auth.cause === 'login-failed' || auth.cause === 'session-ended') {
    return (
      <LoginFailure message={getLoginFailureMessage(auth.error, auth.cause)} onRetry={auth.retry} />
    );
  }
  return <SignedOut onLogin={auth.login} />;
}
