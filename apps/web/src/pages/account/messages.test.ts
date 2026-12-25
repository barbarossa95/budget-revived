import { REQUEST_FAILED_MESSAGE, SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { ApiError } from '../../shared/api/mutator';

import * as messages from './messages';

/** Строка таблицы: название, действие, ошибка и ожидаемый отказ (`null` — своего сообщения нет). */
type FailureCase = readonly [
  name: string,
  action: messages.OperationAction,
  error: unknown,
  expected: messages.OperationFailure | null,
];

/** Таблица отказов (решение 9 design.md): по действию и ошибке. */
const FAILURE_CASES: readonly FailureCase[] = [
  [
    'создание, сетевой сбой',
    'create',
    new ApiError('network', null),
    { text: SERVER_UNREACHABLE_MESSAGE, retry: true, final: false },
  ],
  [
    'создание, 404',
    'create',
    new ApiError('http', 404),
    { text: 'Этот счёт больше недоступен.', retry: false, final: true },
  ],
  [
    'создание, 422',
    'create',
    new ApiError('http', 422),
    { text: 'Проверьте поля операции.', retry: false, final: false },
  ],
  [
    'изменение, 502',
    'update',
    new ApiError('http', 502),
    { text: SERVER_UNREACHABLE_MESSAGE, retry: true, final: false },
  ],
  [
    'изменение, 404',
    'update',
    new ApiError('http', 404),
    { text: 'Эта операция больше недоступна.', retry: false, final: true },
  ],
  [
    'изменение, 422',
    'update',
    new ApiError('http', 422),
    { text: 'Проверьте поля операции.', retry: false, final: false },
  ],
  [
    'удаление, 404',
    'delete',
    new ApiError('http', 404),
    { text: 'Эта операция больше недоступна.', retry: false, final: true },
  ],
  [
    'удаление, 422',
    'delete',
    new ApiError('http', 422),
    { text: REQUEST_FAILED_MESSAGE, retry: false, final: false },
  ],
  ['удаление, 401', 'delete', new ApiError('http', 401), null],
  [
    'переход, 404',
    'transition',
    new ApiError('http', 404),
    { text: REQUEST_FAILED_MESSAGE, retry: false, final: false, refresh: true },
  ],
  [
    'переход, 422',
    'transition',
    new ApiError('http', 422),
    { text: REQUEST_FAILED_MESSAGE, retry: false, final: false, refresh: true },
  ],
  [
    'переход, сетевой сбой',
    'transition',
    new ApiError('network', null),
    { text: SERVER_UNREACHABLE_MESSAGE, retry: true, final: false },
  ],
  [
    'переход, иное исключение',
    'transition',
    new TypeError('boom'),
    { text: REQUEST_FAILED_MESSAGE, retry: false, final: false },
  ],
];

it('отказы по действию и ошибке: сеть и 5xx — общий текст с «Повторить»; 404 и 422 — свои тексты, переход — с обновлением списков; 401 — null; каждый текст модуля — без латиницы', () => {
  for (const [name, action, error, expected] of FAILURE_CASES) {
    expect(messages.getOperationFailure(error, action), name).toEqual(expected);
  }

  // Все тексты модуля: константы и значения словарей пустых вкладок.
  const texts = Object.values(messages).flatMap((value): string[] => {
    if (typeof value === 'string') return [value];
    if (typeof value === 'object' && value !== null) {
      return Object.values(value as Record<string, unknown>).filter(
        (text): text is string => typeof text === 'string',
      );
    }
    return [];
  });
  for (const text of texts) expect(text).not.toMatch(/[A-Za-z]/);
});
