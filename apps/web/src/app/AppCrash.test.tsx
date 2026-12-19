import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router';

import { renderApp } from '../test/render';
import { App } from './App';

// Раздел «Счета» падает при рендере — так в тест попадает ошибка рендера настоящего маршрута.
vi.mock('../pages/AccountsPage', () => ({
  AccountsPage: () => {
    throw new Error('взрыв при рендере');
  },
}));

/** Адрес тестового роутера и кнопки истории — имитируют Back/Forward браузера. */
function HistoryProbe() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <div>
      <output aria-label="Текущий адрес">{location.pathname}</output>
      <button onClick={() => navigate(-1)}>Назад</button>
      <button onClick={() => navigate(1)}>Вперёд</button>
    </div>
  );
}

const renderAppWithHistory = (path: string) =>
  renderApp(
    <>
      <App />
      <HistoryProbe />
    </>,
    { initialEntries: [path], signedIn: true },
  );

const address = () => screen.getByRole('status', { name: 'Текущий адрес' });

beforeEach(() => {
  // Ожидаемая ошибка рендера: лог React в консоль подавлён.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Защита от падения в приложении', () => {
  it('Раздел упал при рендере: запасная страница показана внутри оболочки, навигация остаётся на месте', () => {
    renderAppWithHistory('/accounts');

    // Запасная страница — в содержимом, а не вместо всего приложения.
    expect(within(screen.getByRole('main')).getByText('Что-то пошло не так')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Обновить' })).toBeInTheDocument();
    expect(screen.getByRole('banner')).toHaveTextContent('Budgen Revived');
    expect(screen.getByRole('link', { name: 'Главная' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Счета' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Счета' })).not.toBeInTheDocument();
    expect(console.error).toHaveBeenCalled();
  });

  it('Переход в другой раздел после падения возвращает приложение к работе без перезагрузки', async () => {
    const user = userEvent.setup();
    renderAppWithHistory('/accounts');

    await user.click(screen.getByRole('link', { name: 'Главная' }));

    expect(address()).toHaveTextContent('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Обновить' })).not.toBeInTheDocument();
  });

  it('Back после падения: адрес меняется назад и запасная страница исчезает', async () => {
    const user = userEvent.setup();
    renderAppWithHistory('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Счета' }));
    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Назад' }));

    expect(address()).toHaveTextContent('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Главная' })).toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
  });

  it('Forward снова на упавший раздел: запасная страница показывается заново, приложение не зависает', async () => {
    const user = userEvent.setup();
    renderAppWithHistory('/');
    await user.click(screen.getByRole('link', { name: 'Счета' }));
    await user.click(screen.getByRole('button', { name: 'Назад' }));
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Вперёд' }));

    expect(address()).toHaveTextContent('/accounts');
    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Главная' })).toBeInTheDocument();
  });
});
