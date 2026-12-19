import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MockInstance } from 'vitest';

import { englishAssistiveText } from '../test/a11y';
import { ErrorBoundary } from './ErrorBoundary';

function Bomb(): never {
  throw new Error('взрыв при рендере');
}

// Ожидаемая ошибка рендера: лог React в консоль подавлён.
let consoleError: MockInstance<Console['error']>;
beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Защита от падения', () => {
  it('Раздел упал при рендере: показана запасная страница «Что-то пошло не так» с кнопкой «Обновить»', () => {
    const { container } = render(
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
    // Значок antd подписан по-английски только для скринридеров — от них он скрыт.
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('Перезагрузка после падения: нажатие «Обновить» перезагружает страницу', async () => {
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

  it('Без resetKey упавшая граница не сбрасывается повторным рендером', () => {
    const { rerender } = render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );

    rerender(
      <ErrorBoundary>
        <p>Раздел работает</p>
      </ErrorBoundary>,
    );

    // Адрес не менялся: запасная страница остаётся, возврат к работе — перезагрузка.
    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();
    expect(screen.queryByText('Раздел работает')).not.toBeInTheDocument();
  });
});

describe('Сброс границы ошибок', () => {
  it('Тот же resetKey: повторный рендер оставляет запасную страницу', () => {
    const { rerender } = render(
      <ErrorBoundary resetKey="entry-1">
        <Bomb />
      </ErrorBoundary>,
    );

    rerender(
      <ErrorBoundary resetKey="entry-1">
        <p>Раздел работает</p>
      </ErrorBoundary>,
    );

    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();
    expect(screen.queryByText('Раздел работает')).not.toBeInTheDocument();
  });

  it('Изменившийся resetKey: граница сбрасывается и дети рендерятся заново', () => {
    const { rerender } = render(
      <ErrorBoundary resetKey="entry-1">
        <Bomb />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();

    rerender(
      <ErrorBoundary resetKey="entry-2">
        <p>Раздел работает</p>
      </ErrorBoundary>,
    );

    expect(screen.getByText('Раздел работает')).toBeInTheDocument();
    expect(screen.queryByText('Что-то пошло не так')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Обновить' })).not.toBeInTheDocument();
  });

  it('После сброса граница снова ловит ошибку: возврат на упавшее место показывает запасную страницу', () => {
    const { rerender } = render(
      <ErrorBoundary resetKey="entry-1">
        <Bomb />
      </ErrorBoundary>,
    );
    rerender(
      <ErrorBoundary resetKey="entry-2">
        <p>Раздел работает</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Раздел работает')).toBeInTheDocument();

    rerender(
      <ErrorBoundary resetKey="entry-3">
        <Bomb />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();
    expect(screen.queryByText('Раздел работает')).not.toBeInTheDocument();
  });
});
