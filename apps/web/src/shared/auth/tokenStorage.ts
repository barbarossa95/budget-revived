import { useSyncExternalStore } from 'react';

/**
 * Хранилище токена доступа — внешнее по отношению к React: токен нужен не только
 * компонентам, но и точке отправки запросов, которая читает его синхронно при каждом
 * запросе. React подписывается на изменение через `useSyncExternalStore` (`useAccessToken`).
 *
 * Источник правды — `localStorage`; собственного состояния модуль не держит, кроме
 * подписчиков и запаса в памяти на случай, когда хранилище недоступно (приватный режим,
 * запрет хранения): тогда токен живёт до перезагрузки страницы. Значение — строка или
 * `null`, одинаковые снимки не вызывают лишних рендеров.
 */

export const ACCESS_TOKEN_STORAGE_KEY = 'budgen.access_token';

type Listener = () => void;

const listeners = new Set<Listener>();

/**
 * Запас в памяти — только пока `localStorage` недоступен для записи. После успешной записи
 * снимается, поэтому хранилище остаётся единственным источником значения.
 */
let memoryFallback: string | null = null;

const readStored = (): string | null => {
  try {
    return window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
  } catch {
    // Хранилище недоступно целиком (обращение к нему бросает исключение).
    return null;
  }
};

const notify = () => {
  for (const listener of listeners) listener();
};

const get = (): string | null => readStored() ?? memoryFallback;

const set = (token: string): void => {
  try {
    window.localStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
    memoryFallback = null;
  } catch {
    // Записать не удалось (переполнение, запрет хранения): токен держим в памяти.
    memoryFallback = token;
  }
  notify();
};

const clear = (): void => {
  const hadToken = get() !== null;
  try {
    window.localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
  } catch {
    // Хранилище недоступно: удалять нечего, запас в памяти снимается ниже.
  }
  memoryFallback = null;
  // Токена не было — состояние хранилища не изменилось, подписчики не уведомляются.
  if (hadToken) notify();
};

const subscribe = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const tokenStorage = { get, set, clear, subscribe } as const;

/** Текущий токен доступа (`null`, если его нет), обновляется при каждом изменении хранилища. */
export const useAccessToken = (): string | null =>
  useSyncExternalStore(tokenStorage.subscribe, tokenStorage.get);
