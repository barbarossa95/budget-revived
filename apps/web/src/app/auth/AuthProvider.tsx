import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';

import { getGetMeQueryKey, useGetMe } from '../../shared/api/generated';
import type { UserResponse } from '../../shared/api/generated/model';
import { ApiError } from '../../shared/api/mutator';
import { tokenStorage, useAccessToken } from '../../shared/auth/tokenStorage';

/**
 * Состояние входа: `authenticating` — проверка сессии не завершена (токен есть, текущий
 * пользователь ещё не получен); `authenticated` — сессия подтверждена ответом `GET /api/me`;
 * `unverified` — токен есть, пользователь ещё не получен, а проверка завершилась сетевым сбоем
 * или ответом 5xx (сессия не подтверждена и не отвергнута); `anonymous` — токена нет.
 */
export type AuthStatus = 'authenticating' | 'authenticated' | 'unverified' | 'anonymous';

/** Причина отсутствия токена: запуск без токена, аннулирование сессии ответом 401, выход. */
export type NoTokenCause = 'startup' | 'session-ended' | 'signed-out';

export interface AuthContextValue {
  status: AuthStatus;
  /** Пользователь подтверждённой сессии; `null`, пока сессия не подтверждена. */
  user: UserResponse | null;
  /** Ошибка последнего неудачного запроса текущего пользователя; `null`, если её нет. */
  error: ApiError | null;
  /** Причина отсутствия токена — имеет смысл при статусе `anonymous`. */
  cause: NoTokenCause;
  /** Повтор проверки сессии при `unverified`; в остальных состояниях ничего не делает. */
  retry: () => void;
  /** Выход: удаляет токен и данные прежнего пользователя — до нового входа показывается экран входа. */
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

/**
 * Предохранитель от повторного вызова в одном тике (двойной клик, два вызова из одного
 * обработчика). Проверка состояния запроса из замыкания рендера не спасает: до повторного
 * рендера оба вызова видят «не в полёте».
 *
 * Ссылка выставляется в `true` вызовом сразу, а после каждого коммита повторяет состояние
 * запроса (`inFlight`): так она закрывает лишь промежуток до повторного рендера и не может
 * «залипнуть».
 */
function useInFlightGuard(inFlight: boolean): RefObject<boolean> {
  const guardRef = useRef(false);
  useEffect(() => {
    guardRef.current = inFlight;
  });
  return guardRef;
}

interface SessionFlow {
  token: string | null;
  cause: NoTokenCause;
  logout: () => void;
}

/**
 * Проверка сессии для одного токена: запрос `GET /api/me` вызывается только здесь.
 * Родитель задаёт `key` по токену, поэтому при смене токена компонент пересоздаётся —
 * данные прежнего пользователя не могут попасть в новую сессию.
 */
function SessionProvider({ flow, children }: { flow: SessionFlow; children: ReactNode }) {
  const { token, cause, logout } = flow;
  const me = useGetMe({ query: { enabled: token !== null } });
  const { refetch } = me;

  let status: AuthStatus;
  if (token === null) {
    status = 'anonymous';
  } else if (me.data !== undefined) {
    // В том числе когда фоновая перепроверка не удалась: данные пользователя остаются в кэше.
    status = 'authenticated';
  } else if (me.fetchStatus === 'fetching') {
    // Пользователь ещё не получен, а запрос в полёте — первая проверка или её повтор:
    // экран «Выполняется вход…», действие «Повторить» недоступно (без второго запроса).
    status = 'authenticating';
  } else if (me.error !== null) {
    // Ответ 401 сюда не попадает: точка отправки удаляет токен до выброса ошибки, а провайдер
    // пересоздаётся по ключу-токену — раньше, чем этот экземпляр отрендерился бы с ошибкой
    // (в тестах при 401 статус `unverified` не возникает). Отдельной ветки «401 → остаёмся во
    // входе» не нужно; запасным поведением оставлена обычная ошибка — с «Повторить», а не
    // сплэш без действия.
    status = 'unverified';
  } else {
    status = 'authenticating';
  }

  // Повтор проверки сессии: второй вызов в том же тике не отправляет второй `/api/me`.
  const retryInFlightRef = useInFlightGuard(me.fetchStatus === 'fetching');
  const retry = useCallback(() => {
    if (retryInFlightRef.current || status !== 'unverified') return;
    retryInFlightRef.current = true;
    void refetch();
  }, [status, refetch, retryInFlightRef]);

  // Значение контекста — одно и то же между посторонними рендерами: потребители
  // не перерисовываются из-за рендеров провайдера, не меняющих состояние входа.
  const user = status === 'authenticated' && me.data !== undefined ? me.data.data : null;
  const error = me.error;
  const value = useMemo<AuthContextValue>(
    () => ({ status, user, error, cause, retry, logout }),
    [status, user, error, cause, retry, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Провайдер входа — единственный владелец сессии.
 *
 * Состояние собрано из двух частей: токен (`tokenStorage`) и текущий пользователь (кэш
 * TanStack Query, `GET /api/me`). Как получен токен, провайдер не знает: вход выполняет
 * экран входа (или форма для разработки) и начинает сессию вызовом `startSession`.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const token = useAccessToken();

  // Признак выхода: причина отсутствия токена — «выход», а не «сессия аннулирована».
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

  // Выход важнее аннулирования сессии: после «Выйти» экран входа не говорит о завершённой сессии.
  const cause: NoTokenCause = signedOut ? 'signed-out' : hadToken ? 'session-ended' : 'startup';

  const logout = useCallback(() => {
    // Кэш запросов очищается при исчезновении токена (эффект ниже).
    setSignedOut(true);
    tokenStorage.clear();
  }, []);

  // Токен исчез — выход или отзыв ответом 401: весь кэш принадлежал прежнему пользователю.
  useEffect(() => {
    if (token === null && hadToken) queryClient.clear();
  }, [token, hadToken, queryClient]);

  return (
    <SessionProvider key={token ?? ''} flow={{ token, cause, logout }}>
      {children}
    </SessionProvider>
  );
}
