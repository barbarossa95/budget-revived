import { HANDLED_START_PARAM_KEY, handledStartParam, rememberStartParam } from './startParamMemory';

it('запись и чтение; новое значение заменяет прежнее; недоступное хранилище — без падения и с чтением из памяти; старое значение в хранилище не пересиливает память', () => {
  window.sessionStorage.clear();
  expect(handledStartParam()).toBeNull();

  rememberStartParam('t');
  expect(handledStartParam()).toBe('t');
  expect(window.sessionStorage.getItem(HANDLED_START_PARAM_KEY)).toBe('t');

  rememberStartParam('t2');
  expect(handledStartParam()).toBe('t2');

  // Хранилище бросает исключение при чтении и записи: значение живёт в памяти модуля.
  const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('SecurityError');
  });
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError');
  });
  try {
    expect(() => rememberStartParam('t3')).not.toThrow();
    expect(handledStartParam()).toBe('t3');
    // Чтение восстановлено, запись — нет: в хранилище осталось старое значение, актуальное — в памяти.
    getItem.mockRestore();
    expect(window.sessionStorage.getItem(HANDLED_START_PARAM_KEY)).toBe('t2');
    expect(handledStartParam()).toBe('t3');
    expect(() => rememberStartParam('t4')).not.toThrow();
    expect(handledStartParam()).toBe('t4');
  } finally {
    getItem.mockRestore();
    setItem.mockRestore();
  }
});
