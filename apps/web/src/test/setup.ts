import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

// Файл выполняется перед каждым тестом, в том числе в окружении `node`
// (`// @vitest-environment node`), где `window` нет, — заглушка ставится только в DOM.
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
}
