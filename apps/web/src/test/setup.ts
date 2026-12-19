import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';

// Заглушки глобальных объектов, поставленные тестами и помощником `renderApp`,
// снимаются после каждого теста — в том числе в окружении `node`.
afterEach(() => {
  vi.unstubAllGlobals();
});

// Файл выполняется перед каждым тестом, в том числе в окружении `node`
// (`// @vitest-environment node`), где `window` нет, — заглушки ставятся только в DOM.
if (typeof window !== 'undefined') {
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
