import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Result } from 'antd';
import { useEffect, useReducer, useRef } from 'react';

import { postAuthTelegramPoll, usePostAuthTelegram } from '../../shared/api/generated';
import type { LoginPollRequest, LoginRequestResponse } from '../../shared/api/generated/model';
import {
  SERVER_UNREACHABLE_MESSAGE,
  UNEXPECTED_RESPONSE_MESSAGE,
  isApiError,
  isServerFailure,
} from '../../shared/api/errors';
import { DEV_AUTH_ENABLED } from '../env';
import { ERROR_ALERT_ICON, WARNING_ALERT_ICON } from '../feedback';
import { startSession, useAuth, type NoTokenCause } from './AuthProvider';
import { AuthScreen, LoginFailure } from './AuthScreens';
import { DevLoginForm } from './DevLoginForm';
import {
  CANCEL_LOGIN_LABEL,
  LOGIN_ACTION_LABEL,
  LOGIN_HEADING,
  OPEN_TELEGRAM_LABEL,
  OPENING_TELEGRAM_MESSAGE,
  RESTART_LOGIN_LABEL,
  SESSION_ENDED_MESSAGE,
  WAIT_EXPIRED_HEADING,
  WAIT_EXPIRED_MESSAGE,
  WAITING_FOR_TELEGRAM_MESSAGE,
  getLoginFailureMessage,
} from './messages';

/*
 * Экран входа — владелец потока входа по ссылке бота: создание запроса, открытие ссылки,
 * ожидание, опрос, отмена и истёкшее ожидание. Сессией ведает провайдер (`startSession`):
 * экран лишь передаёт ему полученный токен.
 */

/** Интервал опроса: очередной запрос отправляется через 2 секунды после ответа предыдущего. */
const POLL_INTERVAL_MS = 2_000;

/**
 * Состояния экрана — таблица решения 8 дизайна: `idle` — кнопка «Войти через Telegram»;
 * `creating` — запрос создания в полёте; `waiting` — ссылка открыта, идёт опрос;
 * `failed` — отказ с «Повторить»; `expired` — срок ожидания истёк.
 */
type LoginPhase =
  | { phase: 'idle' }
  | { phase: 'creating' }
  | {
      phase: 'waiting';
      /** Ссылка бота из ответа создания — для «Открыть Telegram». */
      deepLink: string;
      /** Вкладку открыть не удалось: на экране — ссылка. */
      tabBlocked: boolean;
      /** Последний запрос опроса завершён сбоем связи: показывается общее сообщение. */
      connectionProblem: boolean;
    }
  | { phase: 'failed'; message: string }
  | { phase: 'expired' };

type LoginState = LoginPhase & {
  /**
   * Счётчик переводов фокуса на заголовок. Растёт при каждом действии пользователя, после
   * которого кнопка с фокусом исчезает или блокируется («Войти через Telegram», «Отмена»,
   * «Начать заново»): иначе фокус теряется. Ноль — исходный экран, фокус не трогается.
   */
  titleFocus: number;
};

type LoginAction =
  | { type: 'start' }
  | { type: 'created'; deepLink: string; tabBlocked: boolean }
  | { type: 'failed'; message: string }
  | { type: 'pollPending' }
  | { type: 'connectionProblem' }
  | { type: 'expired' }
  | { type: 'reset' };

/**
 * Исходное состояние. Экран появился вместо экранов приложения после выхода или аннулирования
 * сессии (фокус был на элементе, которого больше нет) — фокус переводится на заголовок;
 * при запуске без токена фокус не трогается.
 */
const initialLoginState = (cause: NoTokenCause): LoginState => ({
  phase: 'idle',
  titleFocus: cause === 'startup' ? 0 : 1,
});

const loginReducer = (state: LoginState, action: LoginAction): LoginState => {
  switch (action.type) {
    case 'start':
      // Новый вход начинается с чистого листа: сообщений и ссылки прежней попытки на экране нет.
      return { phase: 'creating', titleFocus: state.titleFocus + 1 };
    case 'created':
      return {
        phase: 'waiting',
        titleFocus: state.titleFocus,
        deepLink: action.deepLink,
        tabBlocked: action.tabBlocked,
        connectionProblem: false,
      };
    case 'failed':
      return { phase: 'failed', message: action.message, titleFocus: state.titleFocus };
    case 'expired':
      return { phase: 'expired', titleFocus: state.titleFocus };
    case 'reset':
      return { phase: 'idle', titleFocus: state.titleFocus + 1 };
    case 'pollPending':
      // Связь восстановилась — общее сообщение уходит, ожидание то же.
      return state.phase === 'waiting' ? { ...state, connectionProblem: false } : state;
    case 'connectionProblem':
      return state.phase === 'waiting' ? { ...state, connectionProblem: true } : state;
  }
};

/** Значение свойства рамки «перевести фокус на заголовок»: на исходном экране — не задано. */
const titleFocusOf = (state: LoginState): number | undefined =>
  state.titleFocus === 0 ? undefined : state.titleFocus;

/** Ожидание подтверждения: данные запроса на вход, местный срок и таймер цепочки опроса. */
interface Waiting {
  /**
   * `login_token` и `secret` — только в памяти экрана, в этом объекте: в хранилища браузера
   * они не пишутся и в консоль не выводятся, телом уходят лишь в запрос опроса.
   */
  request: LoginPollRequest;
  /** Местный срок ожидания: момент создания запроса плюс `expires_in`. */
  deadline: number;
  /** Таймер очередной итерации; `null` — итерация в полёте или цепочка прекращена. */
  timer: ReturnType<typeof setTimeout> | null;
}

/** Действия итерации опроса — их выполняет экран, владеющий состоянием. */
interface PollingHandlers {
  /** Ожидание всё ещё текущее: не отменено и не заменено новым входом. */
  isCurrent: () => boolean;
  /** 202: запрос ещё ждёт подтверждения. */
  onPending: () => void;
  /** 200 с токеном доступа. */
  onToken: (accessToken: string) => void;
  /** 410 либо истёк местный срок. */
  onExpired: () => void;
  /** Сбой связи: сеть, 5xx, таймаут. */
  onConnectionProblem: () => void;
  /** Прочий 4xx и посторонняя ошибка: ответ не по контракту. */
  onContractViolation: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/**
 * Ссылка бота открывается во вкладке: допускается только `https` — иной протокол
 * (в том числе `javascript:`) не открывается.
 */
const isHttpsUrl = (value: string): boolean => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Ответ создания по контракту: непустые `login_token`, `secret` и `deep_link` (ссылка — `https`)
 * и положительный срок. Тип Orval описывает лишь ожидаемую форму — тело пришло по сети
 * и проверяется в рантайме.
 */
const isLoginRequest = (value: unknown): value is LoginRequestResponse =>
  isRecord(value) &&
  isNonEmptyString(value.login_token) &&
  isNonEmptyString(value.secret) &&
  isNonEmptyString(value.deep_link) &&
  isHttpsUrl(value.deep_link) &&
  typeof value.expires_in === 'number' &&
  Number.isFinite(value.expires_in) &&
  value.expires_in > 0;

/** Токен доступа из ответа опроса 200 по контракту — непустая строка; иначе `null`. */
const accessTokenOf = (data: unknown): string | null =>
  isRecord(data) && isNonEmptyString(data.access_token) ? data.access_token : null;

/**
 * Пустая вкладка по клику — синхронно, пока действует временная активация пользователя:
 * вкладка, открытая по ответу асинхронного запроса, блокируется блокировщиком всплывающих окон.
 * `opener` обнуляется сразу, пока вкладка ещё наша: страница ссылки не получит окно приложения.
 */
const openBlankTab = (): Window | null => {
  try {
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    return tab ?? null;
  } catch {
    // Браузер отказал исключением (например, фрейм с запретом всплывающих окон): вкладки нет.
    return null;
  }
};

/** Закрыть вкладку, если она ещё есть; закрыть не удалось — не ошибка потока входа. */
const closeTab = (tab: Window | null): void => {
  try {
    tab?.close();
  } catch {
    // Вкладка уже закрыта или закрыть её нельзя — остаётся как есть.
  }
};

/**
 * Перевести вкладку на ссылку бота. `false` — вкладки нет (браузер не открыл, пользователь
 * успел закрыть, навигация не удалась): ссылкой остаётся сам экран.
 */
const navigateTab = (tab: Window | null, deepLink: string): boolean => {
  if (tab === null || tab.closed) return false;
  try {
    // `replace`: в истории вкладки не остаётся пустой страницы.
    tab.location.replace(deepLink);
    return true;
  } catch {
    closeTab(tab);
    return false;
  }
};

/**
 * Прекратить цепочку опроса: таймер снят. Ответ итерации, которая уже в полёте,
 * игнорируется — ожидание сверяется по ссылке (`PollingHandlers.isCurrent`).
 */
const stopPolling = (waiting: Waiting): void => {
  if (waiting.timer !== null) clearTimeout(waiting.timer);
  waiting.timer = null;
};

/**
 * Итерация опроса: один запрос и разбор ответа; следующая итерация назначается только после
 * ответа — цепочка `setTimeout`, а не `setInterval`, поэтому запросы не накапливаются.
 * Вне компонента: здесь читается время, а компонент остаётся чистым.
 */
const pollLoginRequest = async (waiting: Waiting, handlers: PollingHandlers): Promise<void> => {
  waiting.timer = null;
  // Ожидание отменено или начат новый вход: цепочка прекращена.
  if (!handlers.isCurrent()) return;
  // Местный срок — подстраховка на случай постоянного сбоя связи; сроком владеет сервер (410).
  if (Date.now() >= waiting.deadline) {
    handlers.onExpired();
    return;
  }

  try {
    const result = await postAuthTelegramPoll(waiting.request);
    if (!handlers.isCurrent()) return;
    // Orval типизирует `data` как TokenResponse при любом коде успеха: подтверждение
    // различается по коду 200 и наличию `access_token`, ожидание — по коду 202.
    const { status, data } = result;
    const accessToken = status === 200 ? accessTokenOf(data) : null;
    if (accessToken !== null) {
      handlers.onToken(accessToken);
      return;
    }
    if (status !== 202) {
      handlers.onContractViolation();
      return;
    }
    handlers.onPending();
  } catch (error) {
    if (!handlers.isCurrent()) return;
    // 410 — запроса на вход больше нет (истёк, неизвестен, использован): опрос бессмыслен.
    if (isApiError(error, 410)) {
      handlers.onExpired();
      return;
    }
    // Прочий 4xx и посторонняя ошибка — не по контракту: повтор того же запроса не поможет.
    if (!isServerFailure(error)) {
      handlers.onContractViolation();
      return;
    }
    // Сбой связи (сеть, 5xx, таймаут): общее сообщение, опрос продолжается.
    handlers.onConnectionProblem();
  }

  // Подтверждения нет, а местный срок истёк — ожидание не тянется дальше.
  if (Date.now() >= waiting.deadline) {
    handlers.onExpired();
    return;
  }
  schedulePoll(waiting, handlers);
};

/** Назначить очередную итерацию через интервал; первая — через интервал после создания запроса. */
const schedulePoll = (waiting: Waiting, handlers: PollingHandlers): void => {
  waiting.timer = setTimeout(() => {
    void pollLoginRequest(waiting, handlers);
  }, POLL_INTERVAL_MS);
};

export function LoginScreen() {
  const queryClient = useQueryClient();
  const { cause } = useAuth();
  const [state, dispatch] = useReducer(loginReducer, cause, initialLoginState);

  // Предохранитель двойного клика: работает сразу после первого вызова, не дожидаясь
  // повторного рендера с заблокированной кнопкой. Снимается, когда вход завершён (отказ,
  // истёкшее ожидание) или отменён.
  const startingRef = useRef(false);
  /** Пустая вкладка, открытая по клику: ждёт ссылку, а при отказе закрывается. */
  const tabRef = useRef<Window | null>(null);
  /** Текущее ожидание подтверждения; `null`, когда его нет. Поздние ответы опроса сверяются с ним. */
  const waitingRef = useRef<Waiting | null>(null);

  const createLogin = usePostAuthTelegram();

  // Размонтирование (сессия началась, выход): опрос прекращается, а вкладка, не дождавшаяся
  // ссылки, закрывается. Тело работает только со ссылками и константами, поэтому замыкание
  // первого рендера не устаревает.
  useEffect(
    () => () => {
      const waiting = waitingRef.current;
      if (waiting !== null) stopPolling(waiting);
      waitingRef.current = null;
      closeTab(tabRef.current);
      tabRef.current = null;
    },
    [],
  );

  /** Прекратить ожидание: таймер опроса снят, ответы итераций прежнего ожидания игнорируются. */
  function stopWaiting(): void {
    const waiting = waitingRef.current;
    if (waiting !== null) stopPolling(waiting);
    waitingRef.current = null;
  }

  function fail(message: string): void {
    // Отказ создания: пустая вкладка ссылки уже не дождётся. При отказе опроса вкладки нет —
    // она отдана Telegram'у.
    closeTab(tabRef.current);
    tabRef.current = null;
    stopWaiting();
    startingRef.current = false;
    dispatch({ type: 'failed', message });
  }

  function expire(): void {
    stopWaiting();
    startingRef.current = false;
    dispatch({ type: 'expired' });
  }

  /** Действия итерации опроса: применяются, только если ожидание всё ещё текущее. */
  function pollHandlers(waiting: Waiting): PollingHandlers {
    // Отмена или новый вход во время запроса: ответ прежнего ожидания никому не нужен.
    const isCurrent = (): boolean => waitingRef.current === waiting;
    return {
      isCurrent,
      onPending: () => {
        if (isCurrent()) dispatch({ type: 'pollPending' });
      },
      onConnectionProblem: () => {
        if (isCurrent()) dispatch({ type: 'connectionProblem' });
      },
      onExpired: () => {
        if (isCurrent()) expire();
      },
      onContractViolation: () => {
        if (isCurrent()) fail(UNEXPECTED_RESPONSE_MESSAGE);
      },
      onToken: (accessToken) => {
        // Экран размонтируется, когда провайдер начинает проверку сессии, — опрос прекращается вместе с ним.
        if (isCurrent()) startSession(queryClient, accessToken);
      },
    };
  }

  function created(response: unknown): void {
    if (!isLoginRequest(response)) {
      fail(UNEXPECTED_RESPONSE_MESSAGE);
      return;
    }
    const tab = tabRef.current;
    // Дескриптор больше не нужен: вкладка либо отдана ссылке, либо её не удалось открыть.
    tabRef.current = null;
    const tabBlocked = !navigateTab(tab, response.deep_link);

    const waiting: Waiting = {
      request: { login_token: response.login_token, secret: response.secret },
      deadline: Date.now() + response.expires_in * 1000,
      timer: null,
    };
    waitingRef.current = waiting;
    dispatch({ type: 'created', deepLink: response.deep_link, tabBlocked });
    schedulePoll(waiting, pollHandlers(waiting));
  }

  function start(): void {
    if (startingRef.current) return;
    startingRef.current = true;
    tabRef.current = openBlankTab();
    dispatch({ type: 'start' });
    // Колбэки вызова, а не хука: после размонтирования экрана они не приходят.
    createLogin.mutate(undefined, {
      onSuccess: ({ data }) => created(data),
      onError: (error) => fail(getLoginFailureMessage(error)),
    });
  }

  /** «Отмена» прекращает ожидание; «Начать заново» возвращает исходный экран (ожидание уже прекращено). */
  function reset(): void {
    stopWaiting();
    startingRef.current = false;
    dispatch({ type: 'reset' });
  }

  switch (state.phase) {
    case 'failed':
      // «Повторить» отправляет запрос создания заново — с новой вкладкой.
      return <LoginFailure message={state.message} onRetry={start} />;
    case 'expired':
      return (
        <AuthScreen title={WAIT_EXPIRED_HEADING}>
          <Result
            role="alert"
            icon={null}
            title={WAIT_EXPIRED_HEADING}
            subTitle={WAIT_EXPIRED_MESSAGE}
            extra={
              <div className="app-auth-actions">
                <Button type="primary" block onClick={reset}>
                  {RESTART_LOGIN_LABEL}
                </Button>
              </div>
            }
          />
        </AuthScreen>
      );
    case 'creating':
      return (
        <AuthScreen title={LOGIN_HEADING} focusOn={titleFocusOf(state)}>
          <Result
            icon={null}
            title={LOGIN_HEADING}
            subTitle={<span role="status">{OPENING_TELEGRAM_MESSAGE}</span>}
            extra={
              <div className="app-auth-actions">
                <Button type="primary" block disabled onClick={start}>
                  {LOGIN_ACTION_LABEL}
                </Button>
              </div>
            }
          />
        </AuthScreen>
      );
    case 'waiting':
      return (
        <AuthScreen title={LOGIN_HEADING} focusOn={titleFocusOf(state)}>
          <Result
            icon={null}
            title={LOGIN_HEADING}
            subTitle={<span role="status">{WAITING_FOR_TELEGRAM_MESSAGE}</span>}
            extra={
              <div className="app-auth-actions">
                {/* Сбой связи — status, а не alert: действие от пользователя не требуется, опрос идёт. */}
                {state.connectionProblem && (
                  <Alert
                    className="app-auth-alert"
                    role="status"
                    type="error"
                    showIcon
                    icon={ERROR_ALERT_ICON}
                    title={SERVER_UNREACHABLE_MESSAGE}
                  />
                )}
                {state.tabBlocked && (
                  // Новая вкладка: в этой ссылка унесла бы пользователя из приложения, а с размонтированным экраном погиб бы и запрос на вход.
                  <Button
                    type="primary"
                    block
                    href={state.deepLink}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {OPEN_TELEGRAM_LABEL}
                  </Button>
                )}
                <Button type={state.tabBlocked ? 'default' : 'primary'} block onClick={reset}>
                  {CANCEL_LOGIN_LABEL}
                </Button>
              </div>
            }
          />
        </AuthScreen>
      );
    case 'idle':
      return (
        <AuthScreen title={LOGIN_HEADING} focusOn={titleFocusOf(state)}>
          {/* Токен удалён ответом 401: пользователь узнаёт, почему вернулся на экран входа. */}
          {cause === 'session-ended' && (
            <Alert
              className="app-auth-alert"
              type="warning"
              showIcon
              icon={WARNING_ALERT_ICON}
              title={SESSION_ENDED_MESSAGE}
            />
          )}
          <Result
            icon={null}
            title={LOGIN_HEADING}
            extra={
              <div className="app-auth-actions">
                <Button type="primary" block onClick={start}>
                  {LOGIN_ACTION_LABEL}
                </Button>
              </div>
            }
          />
          {/* Без флага сборки выражение — константа `false`, и сборщик удаляет ветку вместе с модулем формы. */}
          {DEV_AUTH_ENABLED && (
            <div className="app-auth-secondary">
              <DevLoginForm />
            </div>
          )}
        </AuthScreen>
      );
  }
}
