// @vitest-environment node
import { extname } from 'node:path';
import type { ConfigExternal } from 'orval';

// Каталог, который единственный разрешено очищать: в нём нет рукописного кода.
const GENERATED_DIR = 'src/shared/api/generated';

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

// `clean: true` стирает содержимое путей `target` и `schemas` перед каждой генерацией,
// поэтому оба читаются из проекта `budgen` и проверяются как пути, которые затронет очистка.
// Конфигурация и проект могут быть заданы объектом, промисом или функцией — всё это
// приводится к объекту; типы параметров Orval не нужны, проверка структурная.
const readCleanedPaths = async (): Promise<Record<string, unknown>> => {
  const loaded: ConfigExternal = (await import('../../../orval.config')).default;
  const config = typeof loaded === 'function' ? await loaded() : await loaded;
  const project: unknown = config.budgen;
  const options: unknown = typeof project === 'function' ? await project() : await project;
  const output = asRecord(asRecord(options)?.output);
  return { target: output?.target, schemas: output?.schemas };
};

const cleanedPaths = async (): Promise<Record<string, string>> => {
  const paths = await readCleanedPaths();
  for (const [name, value] of Object.entries(paths)) {
    if (typeof value !== 'string') {
      throw new Error(`${name} в orval.config.ts должен быть путём-строкой`);
    }
  }
  return paths as Record<string, string>;
};

const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '');

describe('предохранитель конфигурации Orval', () => {
  it('target и schemas — каталоги без расширения файла', async () => {
    for (const [name, value] of Object.entries(await cleanedPaths())) {
      expect(
        extname(normalize(value)),
        `${name} выглядит как файл: очистка перед генерацией коснётся одного файла, а не каталога`,
      ).toBe('');
    }
  });

  it('target и schemas не выходят за пределы сгенерированного каталога', async () => {
    for (const [name, value] of Object.entries(await cleanedPaths())) {
      const path = normalize(value);
      const inside = path === GENERATED_DIR || path.startsWith(`${GENERATED_DIR}/`);
      expect(
        inside,
        `${name} выходит за пределы ${GENERATED_DIR}: очистка перед генерацией может затронуть рукописный код`,
      ).toBe(true);
      expect(path.split('/'), `${name} не должен ссылаться на каталог выше`).not.toContain('..');
    }
  });
});
