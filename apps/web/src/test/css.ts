import { readFileSync } from 'node:fs';

/** Читает текстовый файл по URL (файл теста + относительный адрес). */
export const readFile = (url: URL): string => readFileSync(url, 'utf8');

// Правило CSS по селектору (без вложенности и комментариев внутри блока); нет правила — пустая строка.
export const cssRule = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? '';
};

/** Блок `@media (…) { … }` целиком, с учётом вложенных фигурных скобок; нет блока — пустая строка. */
export const mediaBlock = (css: string, query: string): string => {
  const start = css.indexOf(`@media ${query} {`);
  if (start === -1) return '';
  let depth = 0;
  for (let index = css.indexOf('{', start); index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    if (css[index] === '}' && (depth -= 1) === 0) return css.slice(start, index + 1);
  }
  return '';
};

/** Значение свойства в пикселях из правила; свойства нет — 0. */
export const pixels = (rule: string, property: string): number => {
  const match = rule.match(new RegExp(`${property}:\\s*(\\d+(?:\\.\\d+)?)px`));
  return match?.[1] ? Number(match[1]) : 0;
};
