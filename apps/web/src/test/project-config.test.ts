// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

/** Текст в одну строку: формулировки README переносятся по строкам произвольно. */
const singleLine = (text: string): string => text.replace(/\s+/g, ' ');

/** Блок структуры репозитория для `root` — строки между открывающим ``` перед `root` и закрывающим ```. */
const treeBlock = (readme: string, root: string): string => {
  const fence = '```';
  const start = readme.indexOf(`${fence}\n${root}\n`);
  expect(start, `в README нет блока структуры ${root}`).toBeGreaterThanOrEqual(0);
  return readme.slice(start + fence.length, readme.indexOf(fence, start + fence.length));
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

  it.each(['apps/web/src/shared/api/mutator.ts', 'apps/web/public/favicon.png'])(
    '%s — рукописный файл, git его отслеживает',
    (sourcePath) => {
      expect(isIgnored(sourcePath)).toBe(false);
    },
  );
});

describe('Настройки веб-клиента', () => {
  it('Шаблон apps/web/.env.example отслеживается git, а локальные файлы настроек игнорируются', () => {
    expect(isIgnored('apps/web/.env.example')).toBe(false);
    expect(isIgnored('apps/web/.env')).toBe(true);
    expect(isIgnored('apps/web/.env.local')).toBe(true);
  });

  it('Шаблон содержит единственный флаг — формы входа для разработки — и предупреждение не включать её вне локальной разработки', () => {
    const example = readFileSync(path.join(webRoot, '.env.example'), 'utf8');

    expect(example).toContain('VITE_DEV_AUTH_ENABLED=false');
    // Формулировки переносятся по строкам файла с комментарием в каждой.
    const text = example.replace(/^# ?/gm, '').replace(/\s+/g, ' ');
    // Настройка имени бота удалена вместе со ссылками-приглашениями через бота.
    expect([...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1!])).toEqual([
      'VITE_DEV_AUTH_ENABLED',
    ]);
    expect(text).toMatch(/не включайте форму вне локальной разработки/);
    // Форма работает в любом браузере, а не только «вне Telegram».
    expect(text).toMatch(/работает в любом браузере/i);
    expect(text).not.toMatch(/вне Telegram/);
  });
});

describe('README описывает вход в веб-клиент', () => {
  const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

  /** Подраздел о входе в веб-клиент — от его заголовка до следующего заголовка того же или более высокого уровня. */
  const webLoginSection = (): string => {
    const start = readme.search(/^#{2,4} .*Вход в веб-клиенте\s*$/m);
    expect(start, 'в README нет заголовка о входе в веб-клиенте').toBeGreaterThanOrEqual(0);
    const level = readme.slice(start).match(/^#+/)![0].length;
    const rest = readme.slice(readme.indexOf('\n', start) + 1);
    const next = rest.search(new RegExp(`^#{1,${level}} `, 'm'));
    return next === -1 ? rest : rest.slice(0, next);
  };

  it('Продукт — веб-приложение, а Telegram используется только для входа', () => {
    expect(singleLine(readme)).toMatch(/веб-приложение[^.]*Telegram используется только для входа/);
  });

  // Тот же перечень, что и grep задачи 7.1 изменения telegram-login.
  it.each([
    ['Mini App', /Mini App/],
    ['initData', /initData/],
    ['startapp', /startapp/],
    ['budgen.handled_start_param', /budgen\.handled_start_param/],
    ['tapps/launchParams', /tapps\/launchParams/],
    ['VITE_TELEGRAM_BOT_USERNAME', /VITE_TELEGRAM_BOT_USERNAME/],
    ['TELEGRAM_INIT_DATA_MAX_AGE_SECONDS', /TELEGRAM_INIT_DATA_MAX_AGE/],
  ])('README и оба шаблона настроек не упоминают %s', (_name, pattern) => {
    for (const file of ['README.md', 'apps/api/.env.example', 'apps/web/.env.example']) {
      expect(readFileSync(path.join(repoRoot, file), 'utf8'), file).not.toMatch(pattern);
    }
  });

  it('Есть подраздел о входе в веб-клиенте с настройками бота, обоими флагами и запуском веб-клиента с флагом разработки', () => {
    const section = webLoginSection();

    // Настройки API, без которых кнопка «Войти через Telegram» не работает, названы рядом с флагами.
    expect(section).toContain('TELEGRAM_BOT_TOKEN');
    expect(section).toContain('TELEGRAM_BOT_UPDATES');
    expect(section).toContain('TELEGRAM_LOGIN_REQUEST_TTL_SECONDS');
    expect(section).toContain('VITE_DEV_AUTH_ENABLED');
    expect(section).toContain('DEV_AUTH_ENABLED');
    expect(section).toMatch(/VITE_DEV_AUTH_ENABLED=true pnpm dev:web/);
    // Флаги обеих сторон названы в одном разделе.
    expect(section).toMatch(/APP_ENV=dev/);
  });

  it('Вход по кнопке, ожидание, форма для разработки, выход, хранилище токена и предельное время ожидания описаны', () => {
    const section = webLoginSection();
    const text = singleLine(section);

    expect(text).toMatch(/экран «Вход» с кнопкой «Войти через Telegram»/);
    expect(text).toContain('Нажмите «Начать» в Telegram. Вход завершится автоматически.');
    expect(text).toMatch(/каждые 2 секунды отправляется `POST \/api\/auth\/telegram\/poll`/);
    expect(section).toContain('Отмена');
    expect(section).toContain('Время ожидания истекло');
    expect(section).toContain('Начать заново');
    // Срок ожидания — срок запроса на вход.
    expect(section).toContain('5 минут');
    // Форма для разработки стоит под кнопкой и работает в любом браузере.
    expect(text).toContain('Форма стоит под кнопкой «Войти через Telegram»');
    expect(text).toContain('работает в любом браузере');
    expect(section).toContain('Выйти');
    expect(section).toContain('budgen.access_token');
    expect(section).toContain('JWT_EXPIRES_SECONDS');
    expect(section).toContain('localStorage');
    expect(section).toMatch(/25 секунд/);
    // Создание запроса на вход, его опрос и заглушка для разработки — три эндпоинта входа.
    expect(section).toContain('POST /api/auth/telegram`');
    expect(section).toContain('POST /api/auth/telegram/poll');
    expect(section).toContain('POST /api/auth/dev');
    // Экрана без Telegram, отправляющего в Telegram, больше нет: вход — по кнопке в любом браузере.
    expect(section).not.toContain('Откройте приложение в Telegram');
  });

  it.each([
    ['токен доступен любому скрипту страницы', 'доступен любому скрипту страницы'],
    ['выход действует только локально', 'действует только локально'],
    ['токен не записывается в журнал', 'не записывается в журнал'],
  ])('Ограничение безопасности токена: %s', (_name, phrase) => {
    expect(webLoginSection()).toContain(phrase);
  });

  it('Принятый риск немедленного подтверждения и однопроцессное ограничение описаны', () => {
    const text = singleLine(webLoginSection());

    // Ссылка входа подтверждается одним нажатием — без второго шага.
    expect(text).toMatch(
      /Ссылка входа подтверждается нажатием «Начать» без дополнительного подтверждения/,
    );
    // Чем это рискованно: нажав чужую ссылку, пользователь входит в чужой браузер.
    expect(text).toMatch(/в чужой браузер — в браузер злоумышленника/);
    // Срок запроса ограничивает только годность ссылки, а не срок выданного токена.
    expect(text).toMatch(/Срок запроса[^;]*ограничивает только время, пока такая ссылка годна/);
    expect(text).toMatch(/отозвать его нельзя/);
    expect(text).toMatch(/единственный сигнал жертве — ответ бота в чате/);
    // Опрос сообщений бота — ровно один процесс на токен бота.
    expect(text).toMatch(/сервис запускается одним процессом/);
  });

  it('Каждая команда `pnpm <скрипт>`, названная в подразделе, объявлена в корневом package.json', () => {
    const scripts = readScripts('package.json');
    const mentioned = new Set(
      [...webLoginSection().matchAll(/pnpm ([a-z][\w:-]*)/g)].map((match) => match[1]!),
    );

    expect([...mentioned]).toEqual(expect.arrayContaining(['dev:web']));
    for (const name of mentioned) {
      expect(scripts[name], `скрипт ${name}`).toBeDefined();
    }
  });

  it('Единственная переменная apps/web/.env.example описана в README', () => {
    const example = readFileSync(path.join(webRoot, '.env.example'), 'utf8');
    const variables = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]!);

    expect(variables).toEqual(['VITE_DEV_AUTH_ENABLED']);
    expect(readme).toContain('apps/web/.env.example');
    for (const variable of variables) {
      expect(readme).toContain(variable);
    }
  });

  it('В структуре репозитория названы бот входа, хранилище токена и вход', () => {
    const apiTree = treeBlock(readme, 'apps/api');
    // Бот получает `/start` и опрашивает сообщения Bot API внутри процесса API.
    expect(apiTree).toMatch(/bot\/\s+# .*\/start/);
    expect(apiTree).toMatch(/bot\/\s+# .*опрос/);
    // В core/ остались токены доступа и общие помощники токенов — без проверки подписи.
    expect(apiTree).toMatch(/core\/\s+# .*токен/);

    const webTree = treeBlock(readme, 'apps/web');
    expect(webTree).toMatch(/auth\/\s+# хранилище токена/);
    expect(webTree).toMatch(/auth\/\s+# вход/);
    expect(webTree).toMatch(/join\/\s+# присоединение по ссылке/);
    // Моста Telegram и параметра запуска в структуре нет.
    expect(webTree).not.toMatch(/\btelegram\//);
    expect(webTree).not.toContain('мост');
  });
});

describe('Структура репозитория в README совпадает с диском', () => {
  const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

  /**
   * Блок структуры для `root`: все названные пути и подкаталоги развёрнутых каталогов
   * (ключ — путь каталога от корня репозитория). Глубина записи — число звеньев псевдографики
   * перед именем, комментарии после `#` отбрасываются.
   */
  const parseTree = (root: string): { paths: string[]; subdirectories: Map<string, string[]> } => {
    const paths: string[] = [];
    const subdirectories = new Map<string, string[]>();
    const parents = [root];
    for (const line of treeBlock(readme, root).trim().split('\n').slice(1)) {
      const match = /^((?:│ {3}| {4})*)(?:├── |└── )(\S.*?)(?:\s+#.*)?$/.exec(line);
      if (match === null) throw new Error(`Строка структуры не разобрана: ${line}`);
      const depth = match[1]!.length / 4;
      parents.length = depth + 1;
      for (const entry of match[2]!.split(', ')) {
        const name = entry.replace(/\/$/, '');
        paths.push([...parents, name].join('/'));
        if (!entry.endsWith('/')) continue;
        if (depth > 0) {
          const parent = parents.join('/');
          subdirectories.set(parent, [...(subdirectories.get(parent) ?? []), name]);
        }
        parents[depth + 1] = name;
      }
    }
    return { paths, subdirectories };
  };

  /** Подкаталоги каталога на диске — без кэшей инструментария, которые git игнорирует. */
  const subdirectoriesOnDisk = (directory: string): string[] =>
    readdirSync(path.join(repoRoot, directory), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== '__pycache__',
      )
      .map((entry) => entry.name)
      .sort();

  it.each(['apps/api', 'apps/web'])('Каждый путь, названный в структуре %s, существует', (root) => {
    const { paths } = parseTree(root);

    expect(paths.length).toBeGreaterThan(5);
    for (const relativePath of paths) {
      expect(existsSync(path.join(repoRoot, relativePath)), relativePath).toBe(true);
    }
  });

  it('В развёрнутых каталогах исходников названы все подкаталоги — и только существующие', () => {
    const sourceRoots = ['apps/api/app', 'apps/web/src'];
    const checked: string[] = [];

    for (const root of ['apps/api', 'apps/web']) {
      for (const [directory, listed] of parseTree(root).subdirectories) {
        const insideSource = sourceRoots.some(
          (source) => directory === source || directory.startsWith(`${source}/`),
        );
        if (!insideSource) continue;
        checked.push(directory);
        expect([...listed].sort(), directory).toEqual(subdirectoriesOnDisk(directory));
      }
    }

    // Проверка не пустая: названы каталоги приложения API и исходников веб-клиента.
    expect(checked).toEqual(
      expect.arrayContaining(['apps/api/app', 'apps/web/src', 'apps/web/src/shared']),
    );
  });

  it('Мост Telegram и параметр запуска удалены из веб-клиента', () => {
    expect(existsSync(path.join(repoRoot, 'apps/web/src/shared/telegram'))).toBe(false);

    const join = readdirSync(path.join(repoRoot, 'apps/web/src/pages/join'));
    expect(join.filter((name) => /^(StartParamGate|startParamMemory)/.test(name))).toEqual([]);
  });

  it('Бот входа и экран входа — модули репозитория, а не только строки README', () => {
    for (const file of [
      'apps/api/app/bot/handlers.py',
      'apps/api/app/bot/runtime.py',
      'apps/web/src/app/auth/LoginScreen.tsx',
    ]) {
      expect(existsSync(path.join(repoRoot, file)), file).toBe(true);
    }
  });
});

describe('README описывает раздел «Счета» веб-клиента', () => {
  const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

  /** Подраздел — от заголовка «Счета в веб-клиенте» до следующего заголовка того же или более высокого уровня. */
  const accountsSection = (): string => {
    const start = readme.search(/^#{2,4} .*Счета в веб-клиенте\s*$/m);
    expect(start, 'в README нет заголовка о разделе «Счета» веб-клиента').toBeGreaterThanOrEqual(0);
    const level = readme.slice(start).match(/^#+/)![0].length;
    const rest = readme.slice(readme.indexOf('\n', start) + 1);
    const next = rest.search(new RegExp(`^#{1,${level}} `, 'm'));
    return next === -1 ? rest : rest.slice(0, next);
  };

  it('Раздел о счетах в веб-клиенте', () => {
    const section = accountsSection();

    // Подраздел — один; перечень pages больше не называет «Счета» заглушкой.
    expect(readme.match(/^### Счета в веб-клиенте\s*$/gm)).toHaveLength(1);
    expect(readme).not.toContain('«Счета» (заглушка)');

    // Что в разделе есть: создание, переименование и удаление владельцем, метки ролей, «Повторить».
    expect(section).toContain('Создать счёт');
    expect(section).toContain('управляет счётом только владелец');
    expect(section).toContain('Ваш счёт');
    expect(section).toContain('Общий счёт');
    expect(section).toContain('Повторить');
    // Чего в нём пока нет.
    expect(section).toMatch(/совместный доступ/);
    expect(section).toMatch(/пагинация, сортировка и поиск/);

    // В структуре apps/web назван каталог раздела.
    const fence = '```';
    const start = readme.indexOf(`${fence}\napps/web\n`);
    expect(start, 'в README нет блока структуры apps/web').toBeGreaterThanOrEqual(0);
    const webTree = readme.slice(start + fence.length, readme.indexOf(fence, start + fence.length));
    expect(webTree).toMatch(/accounts\/\s+# раздел «Счета»: список, форма, подтверждение удаления/);
    expect(webTree).not.toContain('«Счета» (заглушка)');

    // Каждая команда `pnpm <скрипт>`, названная в подразделе, объявлена в корневом package.json.
    const scripts = readScripts('package.json');
    const mentioned = [...section.matchAll(/pnpm ([a-z][\w:-]*)/g)].map((match) => match[1]!);
    expect(mentioned).toEqual(expect.arrayContaining(['dev:api', 'dev:web']));
    for (const name of mentioned) {
      expect(scripts[name], `скрипт ${name}`).toBeDefined();
    }
  });
});

describe('README описывает совместный доступ в веб-клиенте', () => {
  const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

  /** Подраздел «Совместный доступ в веб-клиенте» — до следующего заголовка того же или более высокого уровня. */
  const sharingSection = (): string => {
    const start = readme.search(/^#{2,4} .*Совместный доступ в веб-клиенте\s*$/m);
    expect(
      start,
      'в README нет подраздела о совместном доступе в веб-клиенте',
    ).toBeGreaterThanOrEqual(0);
    const level = readme.slice(start).match(/^#+/)![0].length;
    const rest = readme.slice(readme.indexOf('\n', start) + 1);
    const next = rest.search(new RegExp(`^#{1,${level}} `, 'm'));
    return next === -1 ? rest : rest.slice(0, next);
  };

  it('Раздел о совместном доступе в веб-клиенте', () => {
    expect(readme.match(/^### Совместный доступ в веб-клиенте\s*$/gm)).toHaveLength(1);
    const section = sharingSection();
    // Окно, приглашение по ссылке и присоединение по веб-ссылке.
    expect(section).toContain('Участники счёта');
    expect(section).toContain('Пригласить по ссылке');
    expect(section).toContain('/join/');
    // Ссылка приглашения — всегда веб-адрес: прямой ссылки бота и памяти параметра запуска нет.
    for (const removed of [
      'startapp=',
      'VITE_TELEGRAM_BOT_USERNAME',
      'budgen.handled_start_param',
    ]) {
      expect(section).not.toContain(removed);
    }
    // Способ проверить в разработке двумя пользователями — через форму входа для разработки.
    expect(section).toMatch(/VITE_DEV_AUTH_ENABLED=true pnpm dev:web/);
    expect(section).toContain('формой для разработки');

    // Подраздел о счетах больше не называет совместный доступ отсутствующим.
    const accountsStart = readme.search(/^### Счета в веб-клиенте\s*$/m);
    const accountsSection = readme.slice(accountsStart, readme.indexOf('\n## ', accountsStart));
    expect(accountsSection).not.toContain('совместный доступ (приглашения и участники)');
    expect(accountsSection).not.toContain('появятся вместе с совместным доступом');
  });
});

describe('README описывает экран счёта в веб-клиенте', () => {
  const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

  /** Подраздел «Счёт и операции в веб-клиенте» — до следующего заголовка того же или более высокого уровня. */
  const accountScreenSection = (): string => {
    const start = readme.search(/^#{2,4} .*Счёт и операции в веб-клиенте\s*$/m);
    expect(start, 'в README нет подраздела о счёте в веб-клиенте').toBeGreaterThanOrEqual(0);
    const level = readme.slice(start).match(/^#+/)![0].length;
    const rest = readme.slice(readme.indexOf('\n', start) + 1);
    const next = rest.search(new RegExp(`^#{1,${level}} `, 'm'));
    return next === -1 ? rest : rest.slice(0, next);
  };

  it('Раздел о счёте и операциях в веб-клиенте', () => {
    // Подраздел — один; в нём названы адрес, параметр вкладки, итоги, вкладки и создание операции.
    expect(readme.match(/^### Счёт и операции в веб-клиенте\s*$/gm)).toHaveLength(1);
    const section = accountScreenSection();
    expect(section).toContain('/accounts/');
    expect(section).toContain('?group=');
    expect(section).toContain('Баланс');
    expect(section).toContain('Прогноз');
    expect(section).toContain('Куплено');
    expect(section).toContain('Запланировано');
    expect(section).toContain('Кандидат');
    expect(section).toContain('Добавить операцию');

    // Подраздел о счетах больше не называет экран счёта отсутствующим и говорит, что имя счёта ведёт на него.
    const accountsStart = readme.search(/^### Счета в веб-клиенте\s*$/m);
    expect(accountsStart, 'в README нет подраздела о разделе «Счета»').toBeGreaterThanOrEqual(0);
    const accountsEnd = readme.indexOf('\n## ', accountsStart);
    const accountsText = readme.slice(accountsStart, accountsEnd).replace(/\s+/g, ' ');
    const missing = accountsText.match(/Чего в разделе пока нет:([^.]*)\./);
    expect(missing, 'в подразделе нет перечня «чего в разделе пока нет»').not.toBeNull();
    expect(missing?.[1]).not.toContain('экран счёта');
    expect(accountsText).toMatch(/Имя счёта[^.]*ведёт на экран счёта/);

    // В структуре apps/web назван каталог экрана счёта.
    const fence = '```';
    const start = readme.indexOf(`${fence}\napps/web\n`);
    expect(start, 'в README нет блока структуры apps/web').toBeGreaterThanOrEqual(0);
    const webTree = readme.slice(start + fence.length, readme.indexOf(fence, start + fence.length));
    expect(webTree).toMatch(
      /account\/\s+# экран счёта: итоги, вкладки, список операций, окно операции/,
    );

    // Каждая команда `pnpm <скрипт>`, названная в подразделе, объявлена в корневом package.json.
    const scripts = readScripts('package.json');
    const mentioned = [...section.matchAll(/pnpm ([a-z][\w:-]*)/g)].map((match) => match[1]!);
    expect(mentioned).toEqual(expect.arrayContaining(['dev:api', 'dev:web']));
    for (const name of mentioned) {
      expect(scripts[name], `скрипт ${name}`).toBeDefined();
    }
  });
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
