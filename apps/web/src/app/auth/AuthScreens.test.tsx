import type { ReactElement } from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import {
  REQUEST_FAILED_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
  UNEXPECTED_RESPONSE_MESSAGE,
} from '../../shared/api/errors';
import { ApiError } from '../../shared/api/mutator';
import { englishAssistiveText } from '../../test/a11y';
import { renderApp } from '../../test/render';
import { AppProviders } from '../AppProviders';
import { AuthScreen, AuthSplash, LoginFailure } from './AuthScreens';
import {
  CANCEL_LOGIN_LABEL,
  LOGIN_ACTION_LABEL,
  LOGIN_FAILED_HEADING,
  LOGIN_HEADING,
  OPEN_TELEGRAM_LABEL,
  OPENING_TELEGRAM_MESSAGE,
  RESTART_LOGIN_LABEL,
  RETRY_LABEL,
  SESSION_ENDED_MESSAGE,
  SIGNING_IN_MESSAGE,
  TELEGRAM_UNAVAILABLE_MESSAGE,
  WAIT_EXPIRED_HEADING,
  WAIT_EXPIRED_MESSAGE,
  WAITING_FOR_TELEGRAM_MESSAGE,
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

describe('рамка экрана входа (AuthScreen)', () => {
  /** Рамка с действием рядом: кнопка нужна, чтобы уводить фокус с заголовка. */
  function Frame({ focusOn, title = LOGIN_HEADING }: { focusOn?: number; title?: string }) {
    return (
      <AuthScreen title={title} focusOn={focusOn}>
        <button>Действие</button>
      </AuthScreen>
    );
  }

  it('без focusOn заголовок не получает tabindex и не перехватывает фокус', () => {
    renderApp(<Frame />);

    expect(screenHeading()).not.toHaveAttribute('tabindex');
    expect(screenHeading()).not.toHaveFocus();
  });

  it('с focusOn заголовок программируемо фокусируем и получает фокус при появлении', () => {
    renderApp(<Frame focusOn={1} />);

    expect(screenHeading()).toHaveAttribute('tabindex', '-1');
    expect(screenHeading()).toHaveFocus();
    // Заголовок не входит в порядок Tab: следующая остановка — действие экрана.
    return userEvent
      .setup()
      .tab()
      .then(() => expect(screen.getByRole('button', { name: 'Действие' })).toHaveFocus());
  });

  it('фокус переводится при каждом изменении значения, а при постороннем рендере не возвращается', async () => {
    const view = renderApp(<Frame focusOn={1} />);
    expect(screenHeading()).toHaveFocus();

    // Посторонний рендер — та же цепочка провайдеров и тот же экран.
    const tree = (focusOn: number) => (
      <AppProviders
        queryClient={view.queryClient}
        router={{ type: 'memory', initialEntries: ['/'] }}
      >
        <Frame focusOn={focusOn} title="Другой заголовок" />
      </AppProviders>
    );

    // Пользователь ушёл с заголовка; экран перерисовался с тем же значением — фокус не крадётся.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Действие' }));
    view.rerender(tree(1));
    expect(screen.getByRole('button', { name: 'Действие' })).toHaveFocus();

    // Значение изменилось (действие пользователя перестроило экран) — фокус на заголовке.
    view.rerender(tree(2));
    expect(screen.getByRole('heading', { level: 1, name: 'Другой заголовок' })).toHaveFocus();
  });
});

describe('экран «Не удалось войти» (LoginFailure)', () => {
  const noop = () => {};

  it('заголовок, текст причины и «Повторить» по таблице; ровно один h1; текст для вспомогательных технологий — русский', () => {
    const { container } = renderApp(<LoginFailure message="Причина отказа" onRetry={noop} />);

    // Заголовок — единственный h1 (скрытый) и видимый заголовок экрана.
    expect(screenHeading()).toHaveTextContent('Не удалось войти');
    expect(screen.getAllByText('Не удалось войти')).toHaveLength(2);
    expect(screen.getByText('Причина отказа')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('кнопка вызывает переданный обработчик, а при pending заблокирована', async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    const build = (pending: boolean): ReactElement => (
      <LoginFailure message="Причина отказа" onRetry={onRetry} pending={pending} />
    );

    const view = renderApp(build(false));
    await user.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    view.rerender(build(true));

    const pendingButton = screen.getByRole('button', { name: 'Повторить' });
    expect(pendingButton).toBeDisabled();
    expect(englishAssistiveText(view.container)).toEqual([]);
    await user.click(pendingButton);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('живая область alert: заголовок, причина и кнопка «Повторить» внутри; ровно одна область alert', () => {
    // Экран появляется вместо сплэша без действия пользователя — скринридер объявляет отказ сам.
    const { container } = renderApp(<LoginFailure message="Причина отказа" onRetry={noop} />);

    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Не удалось войти');
    expect(alert).toHaveTextContent('Причина отказа');
    expect(within(alert).getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(englishAssistiveText(container)).toEqual([]);
  });

  it('заголовок не получает tabindex и не перехватывает фокус', () => {
    const view = renderApp(<LoginFailure message="Причина отказа" onRetry={noop} />);
    expect(screenHeading()).not.toHaveAttribute('tabindex');
    expect(screenHeading()).not.toHaveFocus();

    view.rerender(<AuthSplash />);

    expect(screenHeading()).not.toHaveAttribute('tabindex');
    expect(screenHeading()).not.toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('тексты экранов входа', () => {
  it('константы совпадают с буквальными строками спецификации', () => {
    expect(SIGNING_IN_MESSAGE).toBe('Выполняется вход…');
    expect(LOGIN_HEADING).toBe('Вход');
    expect(LOGIN_FAILED_HEADING).toBe('Не удалось войти');
    expect(RETRY_LABEL).toBe('Повторить');
    expect(LOGIN_ACTION_LABEL).toBe('Войти через Telegram');
    expect(OPENING_TELEGRAM_MESSAGE).toBe('Открываем Telegram…');
    expect(WAITING_FOR_TELEGRAM_MESSAGE).toBe(
      'Нажмите «Начать» в Telegram. Вход завершится автоматически.',
    );
    expect(CANCEL_LOGIN_LABEL).toBe('Отмена');
    expect(OPEN_TELEGRAM_LABEL).toBe('Открыть Telegram');
    expect(WAIT_EXPIRED_HEADING).toBe('Время ожидания истекло');
    expect(WAIT_EXPIRED_MESSAGE).toBe('Начните вход заново.');
    expect(RESTART_LOGIN_LABEL).toBe('Начать заново');
    expect(SESSION_ENDED_MESSAGE).toBe('Сессия завершилась. Войдите заново.');
    expect(TELEGRAM_UNAVAILABLE_MESSAGE).toBe('Вход через Telegram недоступен. Попробуйте позже.');
  });

  it('ни один текст не содержит латиницы, кроме имени «Telegram» из текстов спецификации', () => {
    const texts = [
      SIGNING_IN_MESSAGE,
      LOGIN_HEADING,
      LOGIN_FAILED_HEADING,
      RETRY_LABEL,
      LOGIN_ACTION_LABEL,
      OPENING_TELEGRAM_MESSAGE,
      WAITING_FOR_TELEGRAM_MESSAGE,
      CANCEL_LOGIN_LABEL,
      OPEN_TELEGRAM_LABEL,
      WAIT_EXPIRED_HEADING,
      WAIT_EXPIRED_MESSAGE,
      RESTART_LOGIN_LABEL,
      SESSION_ENDED_MESSAGE,
      TELEGRAM_UNAVAILABLE_MESSAGE,
    ];
    for (const text of texts) {
      expect(text.replace(/Telegram/g, '')).not.toMatch(LATIN_LETTERS);
    }
  });
});

describe('сообщение экрана «Не удалось войти» после отказа создания запроса на вход', () => {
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
      '503 с телом',
      new ApiError('http', 503, { detail: 'Вход через Telegram недоступен' }),
      TELEGRAM_UNAVAILABLE_MESSAGE,
    ],
    [
      '422',
      new ApiError('http', 422, { detail: [{ loc: ['body', 'x'], msg: 'Field required' }] }),
      UNEXPECTED_RESPONSE_MESSAGE,
    ],
    [
      '401 с телом',
      new ApiError('http', 401, { detail: 'Недействительный или просроченный токен' }),
      UNEXPECTED_RESPONSE_MESSAGE,
    ],
    ['404', new ApiError('http', 404, { detail: 'Not Found' }), UNEXPECTED_RESPONSE_MESSAGE],
    ['постороннее исключение', new TypeError('boom'), REQUEST_FAILED_MESSAGE],
    ['undefined', undefined, REQUEST_FAILED_MESSAGE],
  ];

  it.each(cases)('%s → %s', (_name, error, expected) => {
    expect(getLoginFailureMessage(error)).toBe(expected);
  });

  it('Общее сообщение и запасное сообщение — те же, что в общем правиле ошибок', () => {
    expect(SERVER_UNREACHABLE_MESSAGE).toBe('Не удалось связаться с сервером. Попробуйте позже.');
    expect(UNEXPECTED_RESPONSE_MESSAGE).toBe(
      'Не удалось прочитать ответ сервера. Попробуйте позже.',
    );
    expect(REQUEST_FAILED_MESSAGE).toBe('Не удалось выполнить запрос. Попробуйте позже.');
  });
});
