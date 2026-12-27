import { act, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import type { Mock } from 'vitest';

import { type AuthContextValue, useAuth } from '../app/auth/AuthProvider';
import { LOGIN_ACTION_LABEL, SESSION_ENDED_MESSAGE } from '../app/auth/messages';
import type {
  LoginRequestResponse,
  TokenResponse,
  UserResponse,
} from '../shared/api/generated/model';
import { SIGNED_IN_USER, createTestQueryClient, renderApp } from './render';

/** Адреса запросов входа и текущего пользователя. */
export const LOGIN_PATH = '/api/auth/telegram';
export const POLL_PATH = '/api/auth/telegram/poll';
export const DEV_LOGIN_PATH = '/api/auth/dev';
export const ME_PATH = '/api/me';

/** Ключ хранилища токена доступа. */
export const TOKEN_KEY = 'budgen.access_token';

/** Пользователь «Иван Петров» — тот же, что создаёт `renderApp({ signedIn: true })`. */
export const IVAN = SIGNED_IN_USER;

/** Ответ выдачи токена: доступ «t1» пользователю «Иван Петров» (значения сценариев спецификации). */
export const TOKEN: TokenResponse = {
  access_token: 't1',
  expires_in: 604800,
  token_type: 'Bearer',
  user: IVAN,
};

/**
 * Ответ создания запроса на вход — значения сценариев спецификации: `login_token` «t»,
 * `secret` «s», ссылка бота «https://t.me/budgen_test_bot?start=t», срок 300 секунд.
 */
export const LOGIN_REQUEST: LoginRequestResponse = {
  login_token: 't',
  secret: 's',
  deep_link: 'https://t.me/budgen_test_bot?start=t',
  expires_in: 300,
};

export const jsonResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// Так отвечает сервер разработки, когда API за прокси не запущен: пустое тело, text/plain.
export const emptyResponse = (status: number) =>
  new Response(null, { status, headers: { 'content-type': 'text/plain' } });

/** 401 на защищённый запрос: токен недействителен. */
export const unauthorized = () =>
  jsonResponse({ detail: 'Недействительный или просроченный токен' }, 401);

/** Ответ создания запроса на вход (`POST /api/auth/telegram`, 200). */
export const loginRequestResponse = (overrides: Partial<LoginRequestResponse> = {}) =>
  jsonResponse({ ...LOGIN_REQUEST, ...overrides }, 200);

/** Ответ опроса: запрос ещё ждёт подтверждения (`POST /api/auth/telegram/poll`, 202). */
export const pendingResponse = () => jsonResponse({ status: 'pending' }, 202);

/** Ответ опроса: запрос подтверждён, токен доступа выдан (200). */
export const tokenResponse = (overrides: Partial<TokenResponse> = {}) =>
  jsonResponse({ ...TOKEN, ...overrides }, 200);

/** Ответ опроса: запрос истёк, неизвестен или уже использован (410). */
export const goneResponse = () =>
  jsonResponse({ detail: 'Запрос на вход истёк или неизвестен' }, 410);

/** Ответ создания: бот не принимает сообщения (503). */
export const telegramUnavailableResponse = () =>
  jsonResponse({ detail: 'Вход через Telegram недоступен' }, 503);

/** Ответ `GET /api/me` с пользователем (по умолчанию «Иван Петров»). */
export const meResponse = (user: UserResponse = IVAN) => jsonResponse(user, 200);

export type Outcome = Response | Error | 'hang';

/** Реализация одного исхода для заглушки `fetch`. */
const outcomeImplementation =
  (outcome: Outcome) =>
  (url: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    if (outcome === 'hang') {
      const signal = init?.signal;
      // Не отвечает, пока запрос не прерван по сигналу (предельное время ожидания).
      return new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome);
  };

/** Каждый вызов fetch отвечает (или отклоняется) следующим элементом списка; дальше — сетевой сбой. */
export const stubFetch = (...outcomes: Outcome[]) => {
  const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
  for (const outcome of outcomes) fetchMock.mockImplementationOnce(outcomeImplementation(outcome));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

/**
 * Заглушка сети по адресу (без строки запроса): n-й запрос адреса получает исход, созданный
 * n-й заготовкой последовательности, после исчерпания — последней (тело ответа читается один
 * раз, поэтому исход создаётся заново на каждый запрос); адрес без последовательности —
 * сетевой сбой. Удобна для опроса и страниц, которые запрашивают один адрес несколько раз.
 */
export const stubFetchRoutes = (routes: Record<string, readonly (() => Outcome)[]>) => {
  const nextIndex = new Map<string, number>();
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    const path = new URL(String(url), 'http://budgen.local').pathname;
    const factories = routes[path];
    if (factories === undefined) return Promise.reject(new TypeError('Failed to fetch'));
    const index = nextIndex.get(path) ?? 0;
    nextIndex.set(path, index + 1);
    return outcomeImplementation(factories[Math.min(index, factories.length - 1)]!())(url, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

type FetchMock = ReturnType<typeof stubFetch>;

/** Вызовы заглушки fetch с заданным адресом. */
export const requestsTo = (fetchMock: FetchMock, url: string) =>
  fetchMock.mock.calls.filter(([requestUrl]) => requestUrl === url);

/** Последовательность адресов всех вызовов заглушки fetch. */
export const requestedUrls = (fetchMock: FetchMock): string[] =>
  fetchMock.mock.calls.map(([url]) => String(url));

/** Заголовок Authorization из параметров вызова fetch. */
export const authorizationOf = (init: RequestInit | undefined): string | null =>
  new Headers(init?.headers).get('authorization');

/** Вкладка, открытая по клику: записи навигации и закрытия (настоящего окна в jsdom нет). */
export interface FakeTab {
  opener: unknown;
  closed: boolean;
  location: { replace: ReturnType<typeof vi.fn> };
  close: ReturnType<typeof vi.fn>;
}

/**
 * `window.open` (jsdom его не реализует) отвечает вкладкой: по клику она открыта пустой,
 * затем экран переводит её на ссылку бота. Тест проверяет вызовы `open`, `location.replace`
 * и `close`.
 */
export const stubWindowOpen = (): { open: Mock<typeof open>; tab: FakeTab } => {
  const tab: FakeTab = {
    opener: {},
    closed: false,
    location: { replace: vi.fn() },
    close: vi.fn(),
  };
  // Имя локальной переменной не совпадает с `open`: иначе `typeof open` в инициализаторе читал бы её саму.
  const openMock = vi.fn<typeof open>().mockReturnValue(tab as unknown as Window);
  vi.stubGlobal('open', openMock);
  return { open: openMock, tab };
};

/** Браузер отказал во вкладке (блокировщик всплывающих окон): `window.open` возвращает `null`. */
export const stubWindowOpenBlocked = (): Mock<typeof open> => {
  const openMock = vi.fn<typeof open>().mockReturnValue(null);
  vi.stubGlobal('open', openMock);
  return openMock;
};

/**
 * Дожидается экрана входа, на который приложение возвращается после ответа 401: кнопка
 * «Войти через Telegram» и уведомление «Сессия завершилась. Войдите заново.» — единственная
 * живая область на странице (уведомления раздела или окна вместе с ним нет).
 */
export const waitForSessionEndedScreen = async (): Promise<void> => {
  expect(await screen.findByRole('button', { name: LOGIN_ACTION_LABEL })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(SESSION_ENDED_MESSAGE);
};

interface AuthProbeProps {
  /** Вызывается после каждого закоммиченного рендера с текущим состоянием входа. */
  onRender: (auth: AuthContextValue, entry: string) => void;
}

/**
 * Щуп состояния входа: печатает статус, имя пользователя, причину и ошибку; кнопки вызывают
 * `retry()` и `logout()` контекста.
 */
export function AuthProbe({ onRender }: AuthProbeProps) {
  const auth = useAuth();
  const error = auth.error;
  useEffect(() => {
    onRender(auth, `${auth.status}/${auth.cause}`);
  });
  return (
    <>
      <output aria-label="Статус">{auth.status}</output>
      <output aria-label="Пользователь">{auth.user?.name ?? 'нет'}</output>
      <output aria-label="Причина">{auth.cause}</output>
      <output aria-label="Ошибка">
        {error === null ? 'нет' : `${error.kind} ${error.status ?? '-'}`}
      </output>
      <button onClick={() => auth.retry()}>Повторить</button>
      <button onClick={() => auth.logout()}>Выйти</button>
    </>
  );
}

/** Кнопка-щуп: вызывает `logout()` контекста входа. */
export function LogoutButton() {
  const { logout } = useAuth();
  return <button onClick={logout}>Завершить сеанс</button>;
}

/** Рендерит щуп состояния входа через настоящую цепочку провайдеров с тестовым `QueryClient`. */
export function renderAuth(queryClient = createTestQueryClient()) {
  const latest: { auth: AuthContextValue | null } = { auth: null };
  // Каждый показанный статус «статус/причина» — для проверок «состояние не возникало».
  const shown: string[] = [];
  const view = renderApp(
    <AuthProbe
      onRender={(auth, entry) => {
        latest.auth = auth;
        shown.push(entry);
      }}
    />,
    { queryClient },
  );
  return { ...view, queryClient, latest, shown };
}

export const statusOutput = () => screen.getByRole('status', { name: 'Статус' });
export const userOutput = () => screen.getByRole('status', { name: 'Пользователь' });
export const causeOutput = () => screen.getByRole('status', { name: 'Причина' });
export const errorOutput = () => screen.getByRole('status', { name: 'Ошибка' });

export const waitStatus = (text: string) =>
  waitFor(() => expect(statusOutput()).toHaveTextContent(text));

export const waitUser = (name: string = IVAN.name) =>
  waitFor(() => expect(userOutput()).toHaveTextContent(name));

/** Показанные статусы, начинающиеся с `prefix` (например, `unverified`). */
export const shownStatuses = (shown: string[], prefix: string) =>
  shown.filter((entry) => entry.startsWith(prefix));

/** «Промотать» фальшивые таймеры внутри act. */
export const advanceTimers = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
