// @vitest-environment node
import { readFileSync } from 'node:fs';

import { AUTH_PATHS, isAuthPath } from './authPaths';

interface Operation {
  security?: unknown;
  [key: string]: unknown;
}

interface Contract {
  security?: unknown;
  paths: Record<string, Record<string, Operation>>;
}

// Контракт читается по пути относительно файла теста: тест работает из любого каталога.
const contract = JSON.parse(
  readFileSync(new URL('../../../../api/openapi.json', import.meta.url), 'utf8'),
) as Contract;

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];

/** Требование безопасности не задано: схемы нет, либо единственное требование — пустое (необязательный вход). */
const isPublic = (security: unknown): boolean =>
  security === undefined ||
  (Array.isArray(security) &&
    security.every((requirement) => Object.keys(requirement).length === 0));

/** «МЕТОД /путь» операций контракта, доступных без токена (без собственной схемы безопасности). */
const publicOperations = (): string[] => {
  const operations: string[] = [];
  for (const [path, item] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!HTTP_METHODS.includes(method)) continue;
      if (isPublic(operation.security ?? contract.security)) {
        operations.push(`${method.toUpperCase()} ${path}`);
      }
    }
  }
  return operations.sort();
};

const HEALTH = 'GET /api/health';
const LOGIN_PATHS = ['/api/auth/dev', '/api/auth/telegram', '/api/auth/telegram/poll'];

describe('эндпоинты входа', () => {
  it('Операции контракта без схемы безопасности — ровно здоровье и три эндпоинта входа', () => {
    expect(publicOperations()).toEqual([
      HEALTH,
      'POST /api/auth/dev',
      'POST /api/auth/telegram',
      'POST /api/auth/telegram/poll',
    ]);
  });

  it('Список совпадает с контрактом: публичные операции, кроме здоровья, — это эндпоинты входа', () => {
    // Новый публичный эндпоинт в контракте ломает проверку, пока список не дополнят сознательно
    // (а эндпоинт здоровья из списка не появится).
    const publicPaths = publicOperations()
      .filter((operation) => operation !== HEALTH)
      .map((operation) => operation.slice(operation.indexOf(' ') + 1))
      .sort();

    expect([...AUTH_PATHS].sort()).toEqual(publicPaths);
    expect(publicPaths).toEqual(LOGIN_PATHS);
  });

  it('Все три эндпоинта входа входят в AUTH_PATHS: создание запроса, опрос и заглушка', () => {
    for (const path of LOGIN_PATHS) expect(AUTH_PATHS.has(path)).toBe(true);
    expect(AUTH_PATHS.size).toBe(3);
  });
});

describe('isAuthPath', () => {
  it.each([
    ['/api/auth/telegram', true],
    ['/api/auth/telegram/poll', true],
    ['/api/auth/telegram/poll?x=1', true],
    ['http://budgen.local/api/auth/telegram/poll', true],
    ['/api/auth/dev', true],
    ['/api/auth/dev?x=1', true],
    ['http://budgen.local/api/auth/telegram', true],
    ['/api/me', false],
    ['/api/health', false],
    ['/api/auth', false],
    ['/api/auth/telegram/', false],
    ['/api/auth/telegram/poll/', false],
    ['/api/auth/telegram/polls', false],
    ['/api/auth/devx', false],
  ])('%s → %s', (url, expected) => {
    expect(isAuthPath(url)).toBe(expected);
  });
});
