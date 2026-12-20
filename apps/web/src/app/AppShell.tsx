import { HomeOutlined, LogoutOutlined, WalletOutlined } from '@ant-design/icons';
import { Button, Flex, theme } from 'antd';
import type { CSSProperties, ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';

import { isJoinPath } from '../pages/join/joinState';
import { RouteErrorBoundary } from './RouteErrorBoundary';
import { useAuth } from './auth/AuthProvider';
import './styles.css';

const NAV_ITEMS: ReadonlyArray<{ to: string; label: string; icon: ReactNode }> = [
  { to: '/', label: 'Главная', icon: <HomeOutlined aria-hidden /> },
  { to: '/accounts', label: 'Счета', icon: <WalletOutlined aria-hidden /> },
];

/**
 * Каркас всех страниц вошедшего пользователя: шапка с названием приложения, именем
 * пользователя и действием «Выйти», содержание раздела и нижняя навигация.
 *
 * Содержание обёрнуто границей ошибок: упавший раздел заменяется запасной страницей
 * внутри `<main>`, а шапка и навигация остаются на месте — переход в другой раздел
 * сбрасывает границу. Активный пункт навигации окрашен в `colorPrimary` темы antd
 * (передаётся в CSS переменной `--app-nav-active-color`, см. `styles.css`).
 *
 * Имя пользователя — обычный текст, не заголовок (единственный `h1` — заголовок страницы).
 * Подтверждения выхода нет: это прототип, а обратный вход требует одного нажатия.
 *
 * С экрана присоединения (`/join/<token>`) нижняя навигация уходит заменой записи истории —
 * как кнопка «К счетам»: иначе «назад» возвращал бы на адрес с токеном и повторял присоединение.
 */
export function AppShell() {
  const { token } = theme.useToken();
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const replace = isJoinPath(pathname);

  return (
    <div className="app" style={{ '--app-nav-active-color': token.colorPrimary } as CSSProperties}>
      <header className="app-header">
        <span className="app-brand">Budgen Revived</span>
        {user !== null && (
          <div className="app-header__session">
            {/* Длинное имя обрезается многоточием; полное имя — в title. */}
            <span className="app-user" title={user.name}>
              {user.name}
            </span>
            <Button type="text" icon={<LogoutOutlined aria-hidden />} onClick={logout}>
              Выйти
            </Button>
          </div>
        )}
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
            replace={replace}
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
