// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import viteConfig from '../../vite.config';

const webRoot = fileURLToPath(new URL('../../', import.meta.url));
const repoRoot = path.resolve(webRoot, '../..');

type Scripts = Record<string, string>;

const readScripts = (file: string): Scripts => {
  const pkg: unknown = JSON.parse(readFileSync(path.join(repoRoot, file), 'utf8'));
  if (typeof pkg !== 'object' || pkg === null || !('scripts' in pkg)) {
    throw new Error(`В ${file} нет секции scripts`);
  }
  return pkg.scripts as Scripts;
};

/** Правила .gitignore говорят, игнорируется ли путь; сам файл создавать не нужно (как в apps/api/tests/test_repo_hygiene.py). */
const isIgnored = (relativePath: string): boolean => {
  let status = 0;
  try {
    execFileSync('git', ['check-ignore', '--no-index', '--quiet', relativePath], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
  } catch (error) {
    // 0 — путь игнорируется, 1 — нет; прочие коды — ошибка самого git.
    status = (error as { status?: number }).status ?? -1;
  }
  if (status !== 0 && status !== 1) {
    throw new Error(`git check-ignore завершился с кодом ${status}`);
  }
  return status === 0;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Сервер разработки (vite.config.ts)', () => {
  it('Порт 5173 строго: занятый порт — ошибка, а не переход на следующий', () => {
    expect(viteConfig.server?.port).toBe(5173);
    expect(viteConfig.server?.strictPort).toBe(true);
  });

  it('Прокси /api ведёт на локальный API по умолчанию', () => {
    expect(viteConfig.server?.proxy?.['/api']).toEqual({
      target: 'http://127.0.0.1:8000',
      changeOrigin: true,
    });
  });

  it('API_PROXY_TARGET задаёт другой адрес API', async () => {
    vi.stubEnv('API_PROXY_TARGET', 'http://api.test:9000');
    vi.resetModules();

    const { default: reloaded } = await import('../../vite.config');

    expect(reloaded.server?.proxy?.['/api']).toMatchObject({ target: 'http://api.test:9000' });
  });

  it('Секция test: jsdom, глобалы vitest и файл заглушек', () => {
    expect(viteConfig.test?.environment).toBe('jsdom');
    expect(viteConfig.test?.globals).toBe(true);
    expect(viteConfig.test?.setupFiles).toContain('./src/test/setup.ts');
  });
});

describe('Сгенерированный клиент не хранится в репозитории', () => {
  it.each([
    'apps/web/src/shared/api/generated/index.ts',
    'apps/web/src/shared/api/generated/default/default.ts',
    'apps/web/src/shared/api/generated/model/healthResponse.ts',
  ])('%s игнорируется git', (ignoredPath) => {
    expect(isIgnored(ignoredPath)).toBe(true);
  });

  it.each(['apps/web/src/shared/api/mutator.ts', 'apps/web/public/favicon.svg'])(
    '%s — рукописный файл, git его отслеживает',
    (sourcePath) => {
      expect(isIgnored(sourcePath)).toBe(false);
    },
  );
});

describe('Корневые скрипты', () => {
  const scripts = readScripts('package.json');

  it('Совместной команды dev нет: части запускаются по отдельности', () => {
    expect(scripts.dev).toBeUndefined();
    expect(scripts['dev:api']).toContain('api-dev');
    expect(scripts['dev:web']).toContain('@budgen/web');
  });

  it('Клиент, сборка и проверки фронтенда объявлены в корне', () => {
    for (const name of ['gen:api', 'build', 'lint:web', 'typecheck:web', 'test:web']) {
      expect(scripts[name], `скрипт ${name}`).toContain('@budgen/web');
    }
  });

  it('check включает проверки фронтенда', () => {
    for (const step of ['pnpm lint:web', 'pnpm typecheck:web', 'pnpm test:web']) {
      expect(scripts.check).toContain(step);
    }
  });
});

describe('Скрипты apps/web', () => {
  it('Линтер падает на предупреждениях (--max-warnings 0) и проверяет форматирование', () => {
    const lint = readScripts('apps/web/package.json').lint;

    expect(lint).toMatch(/eslint \. --max-warnings 0/);
    expect(lint).toContain('prettier --check .');
  });
});
