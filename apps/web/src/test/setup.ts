import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';

// Мост Telegram заменён заглушкой по умолчанию: настоящий SDK в тесты не грузится, а среда
// каждого теста — обычный браузер без данных входа. Поведение самого моста проверяет только
// `shared/telegram/telegramBridge.test.ts` (там заглушка снята, а пакет SDK подменён).
// Тесту, которому нужен Telegram, достаточно переопределить заглушку:
// `vi.mocked(getTelegramInitData).mockReturnValue(…)`; параметр запуска прямой ссылки —
// `vi.mocked(getTelegramStartParam).mockReturnValue(…)`.
vi.mock('../shared/telegram/telegramBridge', () => ({
  getTelegramInitData: vi.fn((): string | null => null),
  initTelegramBridge: vi.fn(),
  getTelegramStartParam: vi.fn((): string | null => null),
}));

// Движение antd в тестах выключено: в jsdom переходы antd не завершаются (событие
// `transitionend` не наступает), и `Modal` остаётся в DOM после закрытия — закрытие
// окна нельзя ни проверить, ни снять блокировку с кнопок. Тема та же, что в приложении,
// отличается только токен `motion` (причина закреплена тестом в `render.test.tsx`).
vi.mock('../app/theme', async (importOriginal) => {
  const original = await importOriginal<typeof import('../app/theme')>();
  return {
    theme: { ...original.theme, token: { ...original.theme.token, motion: false } },
  };
});

// Заглушки глобальных объектов, поставленные тестами и помощником `renderApp`,
// снимаются после каждого теста — в том числе в окружении `node`.
afterEach(() => {
  vi.unstubAllGlobals();
});

// Файл выполняется перед каждым тестом, в том числе в окружении `node`
// (`// @vitest-environment node`), где `window` нет, — заглушки ставятся только в DOM.
if (typeof window !== 'undefined') {
  // Токен доступа хранится в `localStorage`: значение, оставшееся от прошлого теста,
  // не должно переходить в следующий.
  afterEach(() => {
    window.localStorage.clear();
  });

  // antd подписывается на медиазапросы (адаптивная сетка), а jsdom не реализует
  // `window.matchMedia` — компоненты без заглушки падают при первом рендере.
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(), // устаревший API, ещё используется зависимостями antd
      removeListener: vi.fn(), // устаревший API
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });

  // Grid, List, Table, Drawer и формы antd следят за размерами элементов через
  // `ResizeObserver`, которого в jsdom нет. Заглушка ничего не измеряет, но позволяет
  // таким компонентам смонтироваться; в тестовом окружении jsdom `window === globalThis`,
  // поэтому объявление видно и как глобальный `ResizeObserver`.
  class ResizeObserverStub implements ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(window, 'ResizeObserver', {
    writable: true,
    configurable: true,
    value: ResizeObserverStub,
  });
}
