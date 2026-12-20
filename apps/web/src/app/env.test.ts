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

describe('имя бота Telegram VITE_TELEGRAM_BOT_USERNAME', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('не задано, пусто и пробелы — null; «@budgen_test_bot » — «budgen_test_bot»', async () => {
    const load = async (value: string | undefined): Promise<string | null> => {
      vi.stubEnv('VITE_TELEGRAM_BOT_USERNAME', value);
      vi.resetModules();
      return (await import('./env')).TELEGRAM_BOT_USERNAME;
    };

    expect(await load(undefined)).toBeNull();
    expect(await load('')).toBeNull();
    expect(await load('   ')).toBeNull();
    expect(await load('@budgen_test_bot ')).toBe('budgen_test_bot');
  });
});
