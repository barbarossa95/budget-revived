// Флаг читается один раз при импорте модуля, поэтому каждый случай ставит своё значение
// окружения и загружает модуль заново (vi.stubEnv → vi.resetModules → динамический импорт).
describe('флаг сборки DEV_AUTH_ENABLED', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['не задан', undefined, false],
    ["'true'", 'true', true],
    ["'false'", 'false', false],
    ["'TRUE'", 'TRUE', false],
    ["'1'", '1', false],
    ['пустая строка', '', false],
  ])('VITE_DEV_AUTH_ENABLED %s — флаг равен %s', async (_name, value, expected) => {
    // undefined удаляет переменную: случай «не задан» не зависит от окружения разработчика.
    vi.stubEnv('VITE_DEV_AUTH_ENABLED', value);
    vi.resetModules();

    const { DEV_AUTH_ENABLED } = await import('./env');

    expect(DEV_AUTH_ENABLED).toBe(expected);
  });
});
