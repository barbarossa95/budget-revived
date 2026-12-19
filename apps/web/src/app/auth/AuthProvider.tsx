import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { getGetMeQueryKey, useGetMe, usePostAuthTelegram } from '../../shared/api/generated';
import type { UserResponse } from '../../shared/api/generated/model';
import { ApiError } from '../../shared/api/mutator';
import { tokenStorage, useAccessToken } from '../../shared/auth/tokenStorage';
import { getTelegramInitData, initTelegramBridge } from '../../shared/telegram/telegramBridge';

/**
 * Состояние входа: `authenticating` — вход или проверка сессии не завершены;
 * `authenticated` — сессия подтверждена ответом `GET /api/me`; `unverified` — токен есть,
 * пользователь ещё не получен, а проверка завершилась сетевым сбоем или ответом 5xx
 * (сессия не подтверждена и не отвергнута); `anonymous` — токена нет.
 */
export type AuthStatus = 'authenticating' | 'authenticated' | 'unverified' | 'anonymous';

/** Причина отсутствия токена: запуск без токена, отказ входа, аннулирование сессии ответом 401, выход. */
export type NoTokenCause = 'startup' | 'login-failed' | 'session-ended' | 'signed-out';

export interface AuthContextValue {
  status: AuthStatus;
  /** Пользователь подтверждённой сессии; `null`, пока сессия не подтверждена. */
  user: UserResponse | null;
  /** Ошибка последнего неудачного запроса — входа или текущего пользователя; `null`, если её нет. */
  error: ApiError | null;
  /** Причина отсутствия токена — имеет смысл при статусе `anonymous`. */
  cause: NoTokenCause;
  /** Сырые данные входа Telegram; `null` вне Telegram. */
  initData: string | null;
  /** Вход по данным Telegram (кнопки «Войти» и «Повторить» на экране отказа). */
  login: () => void;
  /** Повтор по состоянию: проверка сессии при `unverified`, иначе вход. */
  retry: () => void;
  /** Выход: удаляет токен, блокирует автоматический вход до конца запуска. */
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (value === null) throw new Error('useAuth вызван вне AuthProvider');
  return value;
}

/**
 * Начало сессии с новым токеном. Запись прежнего пользователя удаляется из кэша до записи
 * токена: имя прежнего пользователя не может показаться новому.
 */
export const startSession = (queryClient: QueryClient, accessToken: string): void => {
  queryClient.removeQueries({ queryKey: getGetMeQueryKey() });
  tokenStorage.set(accessToken);
};

/** Ответ 401 на запрос текущего пользователя: токен отзывается точкой отправки. */
const isSessionRejected = (error: ApiError | null): boolean =>
  error instanceof ApiError && error.kind === 'http' && error.status === 401;

/** Причина отсутствия токена: последний отказ входа важнее выхода, выход — важнее аннулирования сессии. */
const noTokenCause = (
  loginFailed: boolean,
  signedOut: boolean,
  hadToken: boolean,
): NoTokenCause => {
  if (loginFailed) return 'login-failed';
  if (signedOut) return 'signed-out';
  return hadToken ? 'session-ended' : 'startup';
};

/** Поток входа по данным Telegram — состояние внешнего уровня провайдера. */
interface LoginFlow {
  token: string | null;
  cause: NoTokenCause;
  initData: string | null;
  /** Запрос входа в полёте либо вот-вот будет отправлен (автоматический вход). */
  pending: boolean;
  /** Ошибка последнего отклонённого запроса входа; `null`, если его не было. */
  loginError: ApiError | null;
  login: () => void;
  logout: () => void;
}

/**
 * Проверка сессии для одного токена: запрос `GET /api/me` вызывается только здесь.
 * Родитель задаёт `key` по токену, поэтому при смене токена компонент пересоздаётся —
 * данные прежнего пользователя не могут попасть в новую сессию.
 */
function SessionProvider({ flow, children }: { flow: LoginFlow; children: ReactNode }) {
  const { token, login } = flow;
  const me = useGetMe({ query: { enabled: token !== null } });
  const { refetch } = me;

  let status: AuthStatus;
  if (flow.pending) {
    status = 'authenticating';
  } else if (token === null) {
    status = 'anonymous';
  } else if (me.data !== undefined) {
    // В том числе когда фоновая перепроверка не удалась: данные пользователя остаются в кэше.
    status = 'authenticated';
  } else if (me.fetchStatus === 'fetching') {
    // Пользователь ещё не получен, а запрос в полёте — первая проверка или её повтор:
    // экран «Выполняется вход…», действие «Повторить» недоступно (без второго запроса).
    status = 'authenticating';
  } else if (isSessionRejected(me.error)) {
    // Токен удаляется точкой отправки: остаёмся во «входе», пока хранилище не обновится.
    status = 'authenticating';
  } else if (me.error !== null) {
    status = 'unverified';
  } else {
    status = 'authenticating';
  }

  const retry = useCallback(() => {
    if (status === 'unverified') void refetch();
    else login();
  }, [status, refetch, login]);

  const value: AuthContextValue = {
    status,
    user: status === 'authenticated' && me.data !== undefined ? me.data.data : null,
    error: me.error ?? flow.loginError,
    cause: flow.cause,
    initData: flow.initData,
    login,
    retry,
    logout: flow.logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Провайдер входа — единственный владелец состояния входа.
 *
 * Состояние собрано из трёх частей: токен (`tokenStorage`), текущий пользователь (кэш
 * TanStack Query, `GET /api/me`) и поток входа по данным Telegram. Внутри Telegram вход
 * выполняется автоматически — не более одного раза за запуск и никогда после «Выйти».
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const token = useAccessToken();
  const [initData] = useState(getTelegramInitData);

  const loginTelegram = usePostAuthTelegram({
    mutation: { onSuccess: ({ data }) => startSession(queryClient, data.access_token) },
  });
  const { mutate: mutateLogin, reset: resetLogin } = loginTelegram;
  const loginPending = loginTelegram.isPending;
  const loginError = loginTelegram.error;

  // Признак выхода: блокирует автоматический вход до конца запуска.
  const [signedOut, setSignedOut] = useState(false);
  // Память о том, что в этом запуске уже был токен: его исчезновение без выхода —
  // аннулирование сессии (ответ 401), а не запуск без токена.
  const [tokenSeen, setTokenSeen] = useState(token);
  const [hadToken, setHadToken] = useState(token !== null);
  if (tokenSeen !== token) {
    setTokenSeen(token);
    if (token !== null) {
      // Появился новый токен — сессия начинается заново.
      setHadToken(true);
      setSignedOut(false);
    }
  }

  const cause = noTokenCause(loginTelegram.status === 'error', signedOut, hadToken);

  // Автоматический вход — только пока в этом запуске не было ни одного запроса входа:
  // запрос переводит мутацию из `idle` навсегда, поэтому запас ровно один. Он тратится
  // и на частый случай «сохранённый токен истёк»: 401 → токен удалён → вход → приложение.
  const autoLogin =
    token === null && initData !== null && !signedOut && loginTelegram.status === 'idle';

  // Предохранитель в `useRef` переживает двойной вызов эффекта в StrictMode: до получения
  // ответа повторный запрос не отправляется.
  const autoLoginFired = useRef(false);
  useEffect(() => {
    if (!autoLogin || autoLoginFired.current || initData === null) return;
    autoLoginFired.current = true;
    mutateLogin({ data: { init_data: initData } });
  }, [autoLogin, initData, mutateLogin]);

  const login = useCallback(() => {
    if (loginPending) return;
    // Данные читаются из моста заново: «Повторить» берёт текущие данные среды Telegram.
    const data = getTelegramInitData();
    if (data !== null) mutateLogin({ data: { init_data: data } });
  }, [loginPending, mutateLogin]);

  const logout = useCallback(() => {
    // Кэш запросов очищается при исчезновении токена (эффект ниже).
    setSignedOut(true);
    resetLogin();
    tokenStorage.clear();
  }, [resetLogin]);

  // Токен исчез — выход или отзыв ответом 401: весь кэш принадлежал прежнему пользователю.
  useEffect(() => {
    if (token === null && hadToken) queryClient.clear();
  }, [token, hadToken, queryClient]);

  // Мост Telegram запускается один раз при монтировании — уже после первого рендера,
  // когда сплэш входа нарисован.
  useEffect(() => {
    initTelegramBridge();
  }, []);

  return (
    <SessionProvider
      key={token ?? ''}
      flow={{
        token,
        cause,
        initData,
        pending: autoLogin || loginPending,
        loginError,
        login,
        logout,
      }}
    >
      {children}
    </SessionProvider>
  );
}
