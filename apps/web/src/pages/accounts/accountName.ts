import type { RuleObject } from 'antd/es/form';

import { NAME_REQUIRED_MESSAGE, NAME_TOO_LONG_MESSAGE } from './messages';

/**
 * Правило названия счёта — то же, что на сервере: 1–100 символов после отбрасывания
 * пробелов по краям, длина считается по кодовым точкам (100 эмодзи — это 100 символов,
 * а не 200 кодовых единиц `String.length`). Сгенерированный клиент тело не проверяет,
 * поэтому проверка — задача формы.
 */
export const ACCOUNT_NAME_MAX_LENGTH = 100;

/** Название, уходящее на сервер: без пробелов по краям (сервер отбрасывает их тоже). */
export const trimAccountName = (value: string): string => value.trim();

/** Длина названия после отбрасывания пробелов по краям — в кодовых точках. */
export const accountNameLength = (value: string): number => [...trimAccountName(value)].length;

/** Отвергает название длиннее `ACCOUNT_NAME_MAX_LENGTH`; пустое отвергает правило `required`. */
const validateAccountNameLength = (_rule: RuleObject, value: unknown): Promise<void> =>
  typeof value === 'string' && accountNameLength(value) > ACCOUNT_NAME_MAX_LENGTH
    ? Promise.reject(new Error(NAME_TOO_LONG_MESSAGE))
    : Promise.resolve();

/** Правила поля «Название» формы счёта. */
export const ACCOUNT_NAME_RULES: RuleObject[] = [
  // `whitespace`: строка из одних пробелов — пустое название.
  { required: true, whitespace: true, message: NAME_REQUIRED_MESSAGE },
  { validator: validateAccountNameLength },
];
