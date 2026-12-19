import { act, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';

import { type AuthContextValue, useAuth } from '../app/auth/AuthProvider';
import { SIGNED_IN_USER, createTestQueryClient, renderApp } from './render';

/** Сырые данные входа Telegram для заглушки моста (`vi.mocked(getTelegramInitData).mockReturnValue(…)`). */
export const TEST_INIT_DATA =
  'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A279058397%7D&auth_date=1700000000&hash=abc123';

/** Пользователь «Иван Петров» — тот же, что создаёт `renderApp({ signedIn: true })`. */
export const IVAN = SIGNED_IN_USER;

export const jsonResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// Так отвечает сервер разработки, когда API за прокси не запущен: пустое тело, text/plain.
export const emptyResponse = (status: number) =>
  new Response(null, { status, headers: { 'content-type': 'text/plain' } });

export const unauthorized = () =>
  jsonResponse({ detail: 'Недействительные данные входа Telegram' }, 401);

export type Outcome = Response | Error | 'hang';

/** Каждый вызов fetch отвечает (или отклоняется) следующим элементом списка; дальше — сетевой сбой. */
export const stubFetch = (...outcomes: Outcome[]) => {
  const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
  for (const outcome of outcomes) {
    if (outcome === 'hang') {
      // Не отвечает, пока запрос не прерван по сигналу (предельное время ожидания).
      fetchMock.mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      );
    } else if (outcome instanceof Error) fetchMock.mockRejectedValueOnce(outcome);
    else fetchMock.mockResolvedValueOnce(outcome);
  }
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

interface AuthProbeProps {
  /** Вызывается после каждого закоммиченного рендера с текущим состоянием входа. */
  onRender: (auth: AuthContextValue, entry: string) => void;
}

/**
 * Щуп состояния входа: печатает статус, имя пользователя, причину и ошибку; кнопки вызывают
 * `retry()`, `login()` и `logout()` контекста.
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
      <button onClick={() => auth.login()}>Войти</button>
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
