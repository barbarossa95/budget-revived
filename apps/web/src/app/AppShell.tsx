import { HomeOutlined, WalletOutlined } from '@ant-design/icons';
import { Flex, Typography } from 'antd';
import type { ReactNode } from 'react';
import { NavLink, Outlet } from 'react-router';

import './styles.css';

const NAV_ITEMS: ReadonlyArray<{ to: string; label: string; icon: ReactNode }> = [
  { to: '/', label: 'Главная', icon: <HomeOutlined aria-hidden /> },
  { to: '/accounts', label: 'Счета', icon: <WalletOutlined aria-hidden /> },
];

/** Каркас всех страниц: заголовок приложения, содержание раздела и нижняя навигация. */
export function AppShell() {
  return (
    <div className="app">
      <header className="app-header">
        <Typography.Title level={4} style={{ margin: 0 }}>
          Budgen Revived
        </Typography.Title>
      </header>
      <main className="app-content">
        <Outlet />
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
