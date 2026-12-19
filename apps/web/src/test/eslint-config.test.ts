// @vitest-environment node
import { ESLint } from 'eslint';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Корень `apps/web`: конфигурация — `eslint.config.js`, правила действуют на пути внутри пакета.
const webRoot = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd: webRoot });

// Линтер проверяет текст как файл по заданному пути (файл на диске не нужен) —
// с теми же правилами, что и команда `pnpm lint:web`.
const lint = async (code: string, file: string) => {
  const results = await eslint.lintText(code, { filePath: path.join(webRoot, file) });
  return results[0]!;
};

// Формы обращения к сети браузера вне сгенерированного клиента.
const NETWORK_ACCESS: Record<string, string> = {
  'fetch(...)': "export const load = () => fetch('/api/health');",
  'self.fetch(...)': "export const load = () => self.fetch('/api/health');",
  'globalThis.fetch(...)': "export const load = () => globalThis.fetch('/api/health');",
  'window.fetch(...)': "export const load = () => window.fetch('/api/health');",
  "window['fetch'](...)": "export const load = () => window['fetch']('/api/health');",
  'присваивание без вызова': 'export const load = fetch;',
};

const MUTATOR = 'src/shared/api/mutator.ts';
const PAGE = 'src/pages/Example.tsx';
const BRIDGE = 'src/shared/telegram/telegramBridge.ts';
const AUTH_PROVIDER = 'src/app/auth/AuthProvider.tsx';

describe.each(Object.entries(NETWORK_ACCESS))(
  'Линтер: обращение к сети в форме «%s»',
  (_form, code) => {
    it('вне mutator.ts — ошибка с подсказкой о единственной точке отправки', async () => {
      const { messages, errorCount } = await lint(code, PAGE);

      expect(errorCount).toBe(1);
      expect(messages[0]?.ruleId).toMatch(/^no-restricted-(globals|syntax)$/);
      expect(messages[0]?.message).toContain('src/shared/api/mutator.ts');
    });

    it('в src/shared/api/mutator.ts — разрешено, замечаний нет', async () => {
      const { messages, errorCount, warningCount } = await lint(code, MUTATOR);

      expect(messages).toEqual([]);
      expect(errorCount).toBe(0);
      expect(warningCount).toBe(0);
    });
  },
);

describe('Линтер: границы исключения', () => {
  it('Исключение действует только для самого mutator.ts, не для соседних файлов', async () => {
    const { errorCount } = await lint(
      "export const load = () => fetch('/api/health');",
      'src/shared/api/mutator.test.ts',
    );

    expect(errorCount).toBe(1);
  });

  it('Код без обращения к сети проходит без замечаний', async () => {
    const { messages, errorCount, warningCount } = await lint(
      "export const healthUrl = '/api/health';",
      PAGE,
    );

    expect(messages).toEqual([]);
    expect(errorCount).toBe(0);
    expect(warningCount).toBe(0);
  });

  it('Сгенерированный клиент линтером не проверяется', async () => {
    const { errorCount, messages } = await lint(
      "export const load = () => fetch('/api/health');",
      'src/shared/api/generated/default/default.ts',
    );

    expect(errorCount).toBe(0);
    expect(messages.some(({ ruleId }) => ruleId?.startsWith('no-restricted'))).toBe(false);
  });
});

// Импорты пакетов SDK Telegram (в том числе тот, от которого зависит сам SDK).
const TELEGRAM_SDK_IMPORTS: Record<string, string> = {
  '@telegram-apps/sdk':
    "import { isTMA } from '@telegram-apps/sdk';\nexport const inTelegram = isTMA;",
  '@telegram-apps/bridge':
    "import { postEvent } from '@telegram-apps/bridge';\nexport const ready = () => postEvent('web_app_ready');",
};

describe.each(Object.entries(TELEGRAM_SDK_IMPORTS))(
  'Линтер: импорт пакета «%s»',
  (_package, code) => {
    it.each([PAGE, AUTH_PROVIDER])(
      'в %s — ошибка с подсказкой о единственном модуле моста',
      async (file) => {
        const { messages, errorCount } = await lint(code, file);

        expect(errorCount).toBe(1);
        expect(messages[0]?.ruleId).toBe('no-restricted-imports');
        expect(messages[0]?.message).toContain('src/shared/telegram/telegramBridge.ts');
      },
    );

    it('в src/shared/telegram/telegramBridge.ts — разрешено, замечаний нет', async () => {
      const { messages, errorCount, warningCount } = await lint(code, BRIDGE);

      expect(messages).toEqual([]);
      expect(errorCount).toBe(0);
      expect(warningCount).toBe(0);
    });
  },
);

describe('Линтер: граница исключения для моста Telegram', () => {
  it('Исключение действует только для самого модуля моста, не для соседних файлов', async () => {
    const { errorCount, messages } = await lint(
      "import { isTMA } from '@telegram-apps/sdk';\nexport const inTelegram = isTMA;",
      'src/shared/telegram/telegramBridge.test.ts',
    );

    expect(errorCount).toBe(1);
    expect(messages[0]?.ruleId).toBe('no-restricted-imports');
  });

  it('Импорт типов из SDK вне моста тоже запрещён', async () => {
    const { errorCount, messages } = await lint(
      "import type { LaunchParams } from '@telegram-apps/sdk';\nexport type Params = LaunchParams;",
      PAGE,
    );

    expect(errorCount).toBe(1);
    expect(messages[0]?.ruleId).toBe('no-restricted-imports');
  });

  it('Подмена пакета в тесте (vi.mock) — не импорт и правилу не подчиняется', async () => {
    const { errorCount, messages } = await lint(
      "vi.mock('@telegram-apps/sdk', () => ({ isTMA: vi.fn() }));",
      'src/shared/telegram/telegramBridge.test.ts',
    );

    expect(errorCount).toBe(0);
    expect(messages.some(({ ruleId }) => ruleId?.startsWith('no-restricted'))).toBe(false);
  });
});
