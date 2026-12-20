import type { ReactElement } from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { REQUEST_FAILED_MESSAGE, SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { ApiError } from '../../shared/api/mutator';
import { englishAssistiveText } from '../../test/a11y';
import { renderApp } from '../../test/render';
import { AuthSplash, LoginFailure, SignedOut, TelegramRequired } from './AuthScreens';
import {
  LOGIN_ACTION_LABEL,
  LOGIN_FAILED_HEADING,
  LOGIN_HEADING,
  RETRY_LABEL,
  SESSION_ENDED_MESSAGE,
  SIGNED_OUT_MESSAGE,
  SIGNING_IN_MESSAGE,
  TELEGRAM_INIT_DATA_REJECTED_MESSAGE,
  TELEGRAM_REQUIRED_HEADING,
  TELEGRAM_REQUIRED_MESSAGE,
  getLoginFailureMessage,
} from './messages';

const LATIN_LETTERS = /[A-Za-z]/;

/** Единственный заголовок экрана — уровня 1. */
const screenHeading = (): HTMLElement => {
  const headings = screen.getAllByRole('heading');
  expect(headings).toHaveLength(1);
  expect(headings[0]).toBe(screen.getByRole('heading', { level: 1 }));
  return headings[0]!;
};

describe('экран «Выполняется вход…» (AuthSplash)', () => {
  it('текст «Выполняется вход…» со статусом, единственный (скрытый) заголовок «Вход», действий нет', () => {
    const { container } = renderApp(<AuthSplash />);

    expect(screen.getByRole('status')).toHaveTextContent('Выполняется вход…');
    expect(screenHeading()).toHaveTextContent('Вход');
    expect(screenHeading()).toHaveClass('app-visually-hidden');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(englishAssistiveText(container)).toEqual([]);
  });
});

describe('экраны входа с заголовком', () => {
  const noop = () => {};

  const screens: Array<[string, ReactElement, string, string, string | null]> = [
    [
      'LoginFailure',
      <LoginFailure message="Причина отказа" onRetry={noop} />,
      'Не удалось войти',
      'Причина отказа',
      'Повторить',
    ],
    [
      'SignedOut',
      <SignedOut onLogin={noop} />,
      'Вход',
      'Чтобы продолжить, войдите в аккаунт.',
      'Войти',
    ],
    [
      'TelegramRequired',
      <TelegramRequired />,
      'Откройте приложение в Telegram',
      'Budgen Revived — это Mini App. Откройте его в Telegram.',
      null,
    ],
  ];

  it.each(screens)(
    '%s: заголовок, текст и действие по таблице; ровно один h1; текст для вспомогательных технологий — русский',
    (_name, screenElement, title, text, action) => {
      const { container } = renderApp(screenElement);

      // Заголовок — единственный h1 (скрытый) и видимый заголовок экрана.
      expect(screenHeading()).toHaveTextContent(title);
      expect(screen.getAllByText(title)).toHaveLength(2);
      expect(screen.getByText(text)).toBeInTheDocument();

      if (action === null) {
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
      } else {
        expect(screen.getByRole('button', { name: action })).toBeInTheDocument();
      }
      expect(englishAssistiveText(container)).toEqual([]);
    },
  );

  it.each([
    [
      'LoginFailure',
      (onAction: () => void, pending: boolean) => (
        <LoginFailure message="Причина отказа" onRetry={onAction} pending={pending} />
      ),
      'Повторить',
    ],
    [
      'SignedOut',
      (onAction: () => void, pending: boolean) => (
        <SignedOut onLogin={onAction} pending={pending} />
      ),
      'Войти',
    ],
  ])(
    '%s: кнопка вызывает переданный обработчик, а при pending заблокирована',
    async (_name, build, action) => {
      const onAction = vi.fn();
      const user = userEvent.setup();

      const view = renderApp(build(onAction, false));
      await user.click(screen.getByRole('button', { name: action }));
      expect(onAction).toHaveBeenCalledTimes(1);

      view.rerender(build(onAction, true));

      const pendingButton = screen.getByRole('button', { name: action });
      expect(pendingButton).toBeDisabled();
      expect(englishAssistiveText(view.container)).toEqual([]);
      await user.click(pendingButton);
      expect(onAction).toHaveBeenCalledTimes(1);
    },
  );
});

describe('доступность: экран отказа объявляется, экран после выхода получает фокус', () => {
  const noop = () => {};

  it('«Не удалось войти»: результат — живая область alert с заголовком, причиной и кнопкой «Повторить»', () => {
    const { container } = renderApp(<LoginFailure message="Причина отказа" onRetry={noop} />);

    // Ровно одна область alert на экране (иначе скринридер объявляет причину дважды).
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Не удалось войти');
    expect(alert).toHaveTextContent('Причина отказа');
    expect(within(alert).getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('«Вход» после выхода: при появлении экрана фокус на скрытом заголовке (tabIndex="-1"), затем Tab ведёт на «Войти»', async () => {
    const { container } = renderApp(<SignedOut onLogin={noop} />);
    const user = userEvent.setup();

    // Экран появляется после нажатия «Выйти»: кнопка, на которой был фокус, исчезла.
    expect(screenHeading()).toHaveFocus();
    expect(screenHeading()).toHaveAttribute('tabindex', '-1');
    // Заголовок не входит в порядок Tab: следующий остановкой — действие экрана.
    await user.tab();
    expect(screen.getByRole('button', { name: 'Войти' })).toHaveFocus();
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('На остальных экранах заголовок не получает tabindex и не перехватывает фокус', () => {
    const view = renderApp(<LoginFailure message="Причина отказа" onRetry={noop} />);
    expect(screenHeading()).not.toHaveAttribute('tabindex');
    expect(screenHeading()).not.toHaveFocus();

    view.rerender(<TelegramRequired />);
    expect(screenHeading()).not.toHaveAttribute('tabindex');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    view.rerender(<AuthSplash />);
    expect(screenHeading()).not.toHaveAttribute('tabindex');
    expect(screenHeading()).not.toHaveFocus();
  });
});

describe('тексты экранов входа', () => {
  it('константы совпадают с буквальными строками спецификации', () => {
    expect(SIGNING_IN_MESSAGE).toBe('Выполняется вход…');
    expect(LOGIN_HEADING).toBe('Вход');
    expect(LOGIN_FAILED_HEADING).toBe('Не удалось войти');
    expect(RETRY_LABEL).toBe('Повторить');
    expect(LOGIN_ACTION_LABEL).toBe('Войти');
    expect(SIGNED_OUT_MESSAGE).toBe('Чтобы продолжить, войдите в аккаунт.');
    expect(TELEGRAM_REQUIRED_HEADING).toBe('Откройте приложение в Telegram');
    expect(TELEGRAM_REQUIRED_MESSAGE).toBe(
      'Budgen Revived — это Mini App. Откройте его в Telegram.',
    );
    expect(TELEGRAM_INIT_DATA_REJECTED_MESSAGE).toBe(
      'Данные входа Telegram недействительны или устарели. Закройте и откройте приложение заново.',
    );
    expect(SESSION_ENDED_MESSAGE).toBe('Сессия завершилась. Войдите заново.');
  });
});

describe('сообщение экрана «Не удалось войти»', () => {
  const cases: Array<[string, unknown, string]> = [
    [
      'сетевой сбой',
      new ApiError('network', null, undefined, { cause: new TypeError('Failed to fetch') }),
      SERVER_UNREACHABLE_MESSAGE,
    ],
    [
      'истёкшее время ожидания',
      new ApiError('network', null, undefined, { timedOut: true }),
      SERVER_UNREACHABLE_MESSAGE,
    ],
    [
      '500 с телом',
      new ApiError('http', 500, { detail: 'Internal Server Error' }),
      SERVER_UNREACHABLE_MESSAGE,
    ],
    ['502 без тела', new ApiError('http', 502), SERVER_UNREACHABLE_MESSAGE],
    [
      '401 с телом',
      new ApiError('http', 401, { detail: 'Недействительные данные входа Telegram' }),
      TELEGRAM_INIT_DATA_REJECTED_MESSAGE,
    ],
    [
      '422',
      new ApiError('http', 422, {
        detail: [{ loc: ['body', 'init_data'], msg: 'Field required' }],
      }),
      TELEGRAM_INIT_DATA_REJECTED_MESSAGE,
    ],
    ['постороннее исключение', new TypeError('boom'), REQUEST_FAILED_MESSAGE],
    ['undefined', undefined, REQUEST_FAILED_MESSAGE],
  ];

  it.each(cases)('%s → %s', (_name, error, expected) => {
    expect(getLoginFailureMessage(error, 'login-failed')).toBe(expected);
  });

  it('Аннулированная сессия (cause session-ended) → «Сессия завершилась. Войдите заново.»', () => {
    expect(getLoginFailureMessage(new ApiError('http', 401), 'session-ended')).toBe(
      'Сессия завершилась. Войдите заново.',
    );
  });

  it('Общее сообщение и запасное сообщение — те же, что в общем правиле ошибок', () => {
    expect(SERVER_UNREACHABLE_MESSAGE).toBe('Не удалось связаться с сервером. Попробуйте позже.');
    expect(REQUEST_FAILED_MESSAGE).toBe('Не удалось выполнить запрос. Попробуйте позже.');
  });

  it('Ни одно сообщение не содержит латиницы, кроме имени продукта «Telegram» из текста спецификации', () => {
    const texts = cases.map(([, error]) => getLoginFailureMessage(error, 'login-failed'));
    texts.push(
      getLoginFailureMessage(new ApiError('http', 401), 'session-ended'),
      SIGNING_IN_MESSAGE,
      LOGIN_HEADING,
      LOGIN_FAILED_HEADING,
      RETRY_LABEL,
      LOGIN_ACTION_LABEL,
      SIGNED_OUT_MESSAGE,
    );

    for (const text of texts) {
      // Технических строк и терминов нет; единственная латиница — имя «Telegram» в сообщении спецификации.
      expect(text.replace(/Telegram/g, '')).not.toMatch(LATIN_LETTERS);
    }
    expect(TELEGRAM_INIT_DATA_REJECTED_MESSAGE).toMatch(/Telegram/);
  });
});
