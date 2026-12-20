// Проверяется настоящий модуль моста: заглушка по умолчанию из `src/test/setup.ts`
// на этот файл не действует, а сам пакет SDK заменён заглушкой ниже.
vi.unmock('./telegramBridge');

/** Параметры запуска в том виде, в каком их возвращает `retrieveLaunchParams` SDK. */
type LaunchParams = { tgWebAppStartParam?: string; tgWebAppData?: { startParam?: string } };

// Пакет SDK в тесты не грузится: функции моста проверяются по вызовам этой заглушки.
const sdk = vi.hoisted(() => ({
  isTMA: vi.fn<() => boolean>(),
  init: vi.fn<(options?: unknown) => () => void>(),
  miniApp: { ready: { ifAvailable: vi.fn() } },
  expandViewport: { ifAvailable: vi.fn() },
  retrieveRawInitData: vi.fn<() => string | undefined>(),
  retrieveLaunchParams: vi.fn<() => LaunchParams>(),
}));

vi.mock('@telegram-apps/sdk', () => sdk);

const INIT_DATA =
  'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A279058397%7D&auth_date=1700000000&hash=abc123';

/** Свежий экземпляр модуля моста (признак «мост запущен» — состояние модуля) в заданной среде. */
const loadBridge = async (inTelegram: boolean) => {
  vi.resetModules();
  sdk.isTMA.mockReturnValue(inTelegram);
  return import('./telegramBridge');
};

const callOrder = (mock: { mock: { invocationCallOrder: number[] } }) =>
  mock.mock.invocationCallOrder[0]!;

afterEach(() => {
  vi.resetAllMocks();
});

describe('мост Telegram: запуск', () => {
  it('вне Telegram мост не используется: ни init, ни готовность, ни максимальная высота не запрашиваются', async () => {
    const bridge = await loadBridge(false);

    bridge.initTelegramBridge();

    expect(sdk.isTMA).toHaveBeenCalled();
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.miniApp.ready.ifAvailable).not.toHaveBeenCalled();
    expect(sdk.expandViewport.ifAvailable).not.toHaveBeenCalled();
  });

  it('в Telegram: init вызван ровно один раз с acceptCustomStyles: false, затем ready и expand — по одному разу и после init', async () => {
    const bridge = await loadBridge(true);

    bridge.initTelegramBridge();

    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledWith({ acceptCustomStyles: false });
    expect(sdk.miniApp.ready.ifAvailable).toHaveBeenCalledTimes(1);
    expect(sdk.expandViewport.ifAvailable).toHaveBeenCalledTimes(1);

    // Готовность и максимальная высота — только после инициализации моста.
    expect(callOrder(sdk.init)).toBeLessThan(callOrder(sdk.miniApp.ready.ifAvailable));
    expect(callOrder(sdk.init)).toBeLessThan(callOrder(sdk.expandViewport.ifAvailable));
  });

  it('повторная инициализация в том же запуске: новых вызовов нет', async () => {
    const bridge = await loadBridge(true);
    bridge.initTelegramBridge();

    bridge.initTelegramBridge();
    bridge.initTelegramBridge();

    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.miniApp.ready.ifAvailable).toHaveBeenCalledTimes(1);
    expect(sdk.expandViewport.ifAvailable).toHaveBeenCalledTimes(1);
  });

  it('исключение из init наружу не выходит: готовность и высота не запрашиваются', async () => {
    const bridge = await loadBridge(true);
    sdk.init.mockImplementation(() => {
      throw new Error('init failed');
    });

    expect(() => bridge.initTelegramBridge()).not.toThrow();
    expect(sdk.miniApp.ready.ifAvailable).not.toHaveBeenCalled();
    expect(sdk.expandViewport.ifAvailable).not.toHaveBeenCalled();
  });

  it('исключение из isTMA при запуске наружу не выходит', async () => {
    const bridge = await loadBridge(true);
    sdk.isTMA.mockImplementation(() => {
      throw new Error('launch params are not available');
    });

    expect(() => bridge.initTelegramBridge()).not.toThrow();
    expect(sdk.init).not.toHaveBeenCalled();
  });
});

describe('мост Telegram: данные входа', () => {
  it('вне Telegram данных входа нет, и SDK их не читает', async () => {
    const bridge = await loadBridge(false);

    expect(bridge.getTelegramInitData()).toBeNull();
    expect(sdk.retrieveRawInitData).not.toHaveBeenCalled();
  });

  it('в Telegram возвращается строка SDK без изменений', async () => {
    const bridge = await loadBridge(true);
    sdk.retrieveRawInitData.mockReturnValue(INIT_DATA);

    expect(bridge.getTelegramInitData()).toBe(INIT_DATA);
  });

  it('SDK не вернул данных (undefined) — null', async () => {
    const bridge = await loadBridge(true);
    sdk.retrieveRawInitData.mockReturnValue(undefined);

    expect(bridge.getTelegramInitData()).toBeNull();
  });

  it('исключение из SDK при чтении данных входа наружу не выходит — null', async () => {
    const bridge = await loadBridge(true);
    sdk.retrieveRawInitData.mockImplementation(() => {
      throw new Error('LaunchParamsRetrieveError');
    });

    expect(bridge.getTelegramInitData()).toBeNull();
  });

  it('исключение из isTMA при чтении данных входа наружу не выходит — null', async () => {
    const bridge = await loadBridge(false);
    sdk.isTMA.mockImplementation(() => {
      throw new Error('launch params are not available');
    });

    expect(bridge.getTelegramInitData()).toBeNull();
  });
});

describe('мост Telegram: параметр запуска', () => {
  it('вне Telegram — null без чтения SDK; в Telegram — tgWebAppStartParam, иначе start_param initData; ошибка SDK — null', async () => {
    const bridge = await loadBridge(false);

    // Вне Telegram параметра нет, и SDK не читается.
    expect(bridge.getTelegramStartParam()).toBeNull();
    expect(sdk.retrieveLaunchParams).not.toHaveBeenCalled();

    // В Telegram: параметр прямой ссылки — без изменений.
    sdk.isTMA.mockReturnValue(true);
    sdk.retrieveLaunchParams.mockReturnValue({ tgWebAppStartParam: 'invite-token' });
    expect(bridge.getTelegramStartParam()).toBe('invite-token');

    // Без tgWebAppStartParam — запасной источник: start_param разобранных данных входа.
    sdk.retrieveLaunchParams.mockReturnValue({ tgWebAppData: { startParam: 'from-init-data' } });
    expect(bridge.getTelegramStartParam()).toBe('from-init-data');
    sdk.retrieveLaunchParams.mockReturnValue({});
    expect(bridge.getTelegramStartParam()).toBeNull();

    // Исключение SDK наружу не выходит.
    sdk.retrieveLaunchParams.mockImplementation(() => {
      throw new Error('LaunchParamsRetrieveError');
    });
    expect(bridge.getTelegramStartParam()).toBeNull();
  });
});
