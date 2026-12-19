import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ErrorBoundary } from './ErrorBoundary';

function Bomb(): never {
  throw new Error('взрыв при рендере');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Защита от падения', () => {
  it('Раздел упал при рендере: показана запасная страница «Что-то пошло не так» с кнопкой «Обновить»', () => {
    // Лог ошибки React в тесте подавлен.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Обновить' })).toBeInTheDocument();
    expect(consoleError).toHaveBeenCalled();
    expect(
      consoleError.mock.calls.some(
        (args) => args[0] === 'Ошибка рендера в разделе приложения:' && args[1] instanceof Error,
      ),
    ).toBe(true);
  });

  it('Перезагрузка после падения: нажатие «Обновить» перезагружает страницу', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    // В jsdom свойство `location.reload` неконфигурируемо, поэтому `location` подменяется целиком.
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });

    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    await userEvent.setup().click(screen.getByRole('button', { name: 'Обновить' }));

    expect(reload).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();
  });

  it('Без ошибки: дети рендерятся как есть, запасной страницы нет', () => {
    render(
      <ErrorBoundary>
        <p>Раздел работает</p>
      </ErrorBoundary>,
    );

    expect(screen.getByText('Раздел работает')).toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
  });
});
