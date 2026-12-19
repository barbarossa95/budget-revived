import { act, renderHook } from '@testing-library/react';

import { ACCESS_TOKEN_STORAGE_KEY, tokenStorage, useAccessToken } from './tokenStorage';

const readStored = () => window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);

afterEach(() => {
  vi.restoreAllMocks();
  // Запас в памяти не виден через localStorage — снимается самим хранилищем.
  tokenStorage.clear();
});

describe('хранилище токена', () => {
  it('Ключ хранилища — budgen.access_token', () => {
    expect(ACCESS_TOKEN_STORAGE_KEY).toBe('budgen.access_token');
  });

  it('Без токена: get возвращает null, ключа в localStorage нет', () => {
    expect(tokenStorage.get()).toBeNull();
    expect(readStored()).toBeNull();
  });

  it('set записывает токен в localStorage, и get его возвращает', () => {
    tokenStorage.set('t1');

    expect(readStored()).toBe('t1');
    expect(tokenStorage.get()).toBe('t1');
  });

  it('Значение, записанное в localStorage напрямую (другая вкладка, прошлый запуск), читается get', () => {
    window.localStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, 't-direct');

    expect(tokenStorage.get()).toBe('t-direct');
  });

  it('clear удаляет ключ из хранилища', () => {
    tokenStorage.set('t1');

    tokenStorage.clear();

    expect(readStored()).toBeNull();
    expect(tokenStorage.get()).toBeNull();
  });

  it('Повторная set заменяет токен', () => {
    tokenStorage.set('t1');
    tokenStorage.set('t2');

    expect(tokenStorage.get()).toBe('t2');
  });
});

describe('подписка на хранилище токена', () => {
  it('Подписчик уведомлён при set', () => {
    const listener = vi.fn();
    tokenStorage.subscribe(listener);

    tokenStorage.set('t1');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('Подписчик уведомлён при clear, когда токен был', () => {
    tokenStorage.set('t1');
    const listener = vi.fn();
    tokenStorage.subscribe(listener);

    tokenStorage.clear();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(tokenStorage.get()).toBeNull();
  });

  it('Подписчик не уведомлён при clear без токена', () => {
    const listener = vi.fn();
    tokenStorage.subscribe(listener);

    tokenStorage.clear();
    tokenStorage.clear();

    expect(listener).not.toHaveBeenCalled();
  });

  it('После отписки уведомлений нет', () => {
    const listener = vi.fn();
    const unsubscribe = tokenStorage.subscribe(listener);
    unsubscribe();

    tokenStorage.set('t1');
    tokenStorage.clear();

    expect(listener).not.toHaveBeenCalled();
  });

  it('Отписка повторным вызовом безопасна, остальные подписчики получают уведомления', () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = tokenStorage.subscribe(first);
    tokenStorage.subscribe(second);
    unsubscribeFirst();
    unsubscribeFirst();

    tokenStorage.set('t1');

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('недоступный localStorage', () => {
  it('Запись бросает исключение (QuotaExceededError): set не бросает, токен читается из памяти', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });

    expect(() => tokenStorage.set('t1')).not.toThrow();
    expect(tokenStorage.get()).toBe('t1');

    tokenStorage.clear();

    expect(tokenStorage.get()).toBeNull();
  });

  it('Хранилище недоступно целиком: без падения — null без записи, токен — из памяти', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });

    expect(tokenStorage.get()).toBeNull();

    expect(() => tokenStorage.set('t-memory')).not.toThrow();
    expect(tokenStorage.get()).toBe('t-memory');

    expect(() => tokenStorage.clear()).not.toThrow();
    expect(tokenStorage.get()).toBeNull();
  });
});

describe('хук useAccessToken', () => {
  it('Возвращает null → токен после set → null после clear', () => {
    const { result } = renderHook(() => useAccessToken());
    expect(result.current).toBeNull();

    act(() => tokenStorage.set('t1'));
    expect(result.current).toBe('t1');

    act(() => tokenStorage.clear());
    expect(result.current).toBeNull();
  });

  it('Замена токена обновляет значение хука', () => {
    const { result } = renderHook(() => useAccessToken());

    act(() => tokenStorage.set('t1'));
    act(() => tokenStorage.set('t2'));

    expect(result.current).toBe('t2');
  });
});
