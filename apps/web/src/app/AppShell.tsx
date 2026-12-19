import { HomeOutlined, WalletOutlined } from '@ant-design/icons';
import { Flex, theme } from 'antd';
import type { CSSProperties, ReactNode } from 'react';
import { NavLink, Outlet } from 'react-router';

import { RouteErrorBoundary } from './RouteErrorBoundary';
import './styles.css';

const NAV_ITEMS: ReadonlyArray<{ to: string; label: string; icon: ReactNode }> = [
  { to: '/', label: 'Главная', icon: <HomeOutlined aria-hidden /> },
  { to: '/accounts', label: 'Счета', icon: <WalletOutlined aria-hidden /> },
];

/**
 * Каркас всех страниц: название приложения, содержание раздела и нижняя навигация.
 *
 * Содержание обёрнуто границей ошибок: упавший раздел заменяется запасной страницей
 * внутри `<main>`, а шапка и навигация остаются на месте — переход в другой раздел
 * сбрасывает границу. Активный пункт навигации окрашен в `colorPrimary` темы antd
 * (передаётся в CSS переменной `--app-nav-active-color`, см. `styles.css`).
 */
export function AppShell() {
  const { token } = theme.useToken();

  return (
    <div className="app" style={{ '--app-nav-active-color': token.colorPrimary } as CSSProperties}>
      <header className="app-header">
        <span className="app-brand">Budgen Revived</span>
      </header>
      <main className="app-content">
        <RouteErrorBoundary>
          <Outlet />
        </RouteErrorBoundary>
      </main>
      <Flex
        component="nav"
        className="app-nav"
        aria-label="Основные разделы"
        align="stretch"
        justify="space-around"
      >
        {NAV_ITEMS.map(({ to, label, icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
              isActive ? 'app-nav__item app-nav__item--active' : 'app-nav__item'
            }
          >
            {icon}
            <span>{label}</span>
          </NavLink>
        ))}
      </Flex>
    </div>
  );
}
