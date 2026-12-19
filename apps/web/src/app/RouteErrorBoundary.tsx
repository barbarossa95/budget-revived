import type { ReactNode } from 'react';
import { useLocation } from 'react-router';

import { ErrorBoundary } from './ErrorBoundary';

/**
 * Граница ошибок внутри роутера: сбрасывается при смене записи истории (переход,
 * Back/Forward), поэтому после падения раздела навигация возвращает приложение к работе,
 * а не оставляет запасную страницу на всех адресах.
 */
export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();

  return <ErrorBoundary resetKey={location.key}>{children}</ErrorBoundary>;
}
