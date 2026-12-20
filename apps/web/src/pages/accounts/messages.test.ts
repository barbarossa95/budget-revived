import { REQUEST_FAILED_MESSAGE, SERVER_UNREACHABLE_MESSAGE } from '../../shared/api/errors';
import { ApiError } from '../../shared/api/mutator';

import * as messages from './messages';

/** Русский текст без латиницы (допустимы цифры, кавычки-«ёлочки», типографские знаки). */
const RUSSIAN_TEXT = /^[А-Яа-яЁё0-9 «»…—.,:()?!/+%-]+$/;

describe('тексты раздела «Счета»', () => {
  it('каждый текст модуля — русская строка без латиницы', () => {
    // Все текстовые константы и результаты всех функций модуля (с именем счёта).
    const texts = Object.values(messages).flatMap((value): string[] => {
      if (typeof value === 'string') return [value];
      if (typeof value === 'function') {
        const result = (value as (name: string) => unknown)('Наличные');
        return typeof result === 'string' ? [result] : [];
      }
      return [];
    });

    expect(texts.length).toBeGreaterThan(15);
    for (const text of texts) expect(text, text).toMatch(RUSSIAN_TEXT);
  });

  it('метки роли: владелец — «Ваш счёт», участник — «Общий счёт», иное значение — без метки', () => {
    expect(messages.roleLabel('owner')).toBe('Ваш счёт');
    expect(messages.roleLabel('member')).toBe('Общий счёт');
    expect(messages.roleLabel('admin')).toBeNull();
    expect(messages.OWNER_ROLE_LABEL).toMatch(RUSSIAN_TEXT);
    expect(messages.MEMBER_ROLE_LABEL).toMatch(RUSSIAN_TEXT);
  });

  it('доступные имена действий и текст подтверждения включают имя счёта', () => {
    expect(messages.renameActionLabel('Наличные')).toBe('Переименовать счёт «Наличные»');
    expect(messages.deleteActionLabel('Наличные')).toBe('Удалить счёт «Наличные»');
    expect(messages.deleteConfirmation('Наличные')).toBe(
      'Удалить счёт «Наличные»? Это действие необратимо.',
    );
  });

  it('тексты, заданные спецификацией', () => {
    expect(messages.ACCOUNTS_TITLE).toBe('Счета');
    expect(messages.LOADING_MESSAGE).toBe('Загружаем счета…');
    expect(messages.EMPTY_MESSAGE).toBe('Счетов пока нет.');
    expect(messages.EMPTY_HINT).toBe('Создайте первый счёт, чтобы начать учёт расходов.');
    expect(messages.CREATE_ACTION).toBe('Создать счёт');
    expect(messages.NAME_REQUIRED_MESSAGE).toBe('Введите название счёта.');
    expect(messages.NAME_TOO_LONG_MESSAGE).toBe('Название — не длиннее 100 символов.');
    expect(messages.NAME_REJECTED_MESSAGE).toBe('Проверьте название счёта.');
    expect(messages.ACCOUNT_UNAVAILABLE_MESSAGE).toBe('Этот счёт больше недоступен.');
    expect(messages.RETRY_LABEL).toBe('Повторить');
  });

  it('общие сообщения — константы из shared/api/errors (один источник с приложением)', () => {
    const network = messages.getAccountFailure(new ApiError('network', null));
    expect(network?.text).toBe(SERVER_UNREACHABLE_MESSAGE);
    const other = messages.getAccountFailure(new TypeError('boom'));
    expect(other?.text).toBe(REQUEST_FAILED_MESSAGE);
  });
});

describe('getAccountFailure: сообщение об ошибке изменения по объекту ошибки', () => {
  it.each([
    ['сетевой сбой', new ApiError('network', null)],
    ['истёкшее время ожидания', new ApiError('network', null, undefined, { timedOut: true })],
    ['500', new ApiError('http', 500, { detail: 'Internal Server Error' })],
    ['502 без тела', new ApiError('http', 502, undefined)],
    ['503', new ApiError('http', 503, { status: 'degraded' })],
  ])('%s — общее сообщение с «Повторить»', (_name, error) => {
    expect(messages.getAccountFailure(error)).toEqual({
      text: SERVER_UNREACHABLE_MESSAGE,
      retry: true,
      final: false,
    });
  });

  it('422 — название отклонено, без «Повторить»', () => {
    expect(messages.getAccountFailure(new ApiError('http', 422, { detail: [] }))).toEqual({
      text: 'Проверьте название счёта.',
      retry: false,
      final: false,
    });
  });

  it('404 — счёт недоступен: отказ окончательный', () => {
    expect(messages.getAccountFailure(new ApiError('http', 404, { detail: 'Not Found' }))).toEqual({
      text: 'Этот счёт больше недоступен.',
      retry: false,
      final: true,
    });
  });

  it('401 — собственного сообщения нет: раздел заменяет экран входа', () => {
    expect(messages.getAccountFailure(new ApiError('http', 401, { detail: 'x' }))).toBeNull();
  });

  it.each([
    ['403', new ApiError('http', 403, { detail: 'Forbidden' })],
    ['413', new ApiError('http', 413, { detail: 'Payload Too Large' })],
    ['неизвестное исключение', new TypeError('boom')],
  ])('%s — запасное сообщение без «Повторить»', (_name, error) => {
    expect(messages.getAccountFailure(error)).toEqual({
      text: REQUEST_FAILED_MESSAGE,
      retry: false,
      final: false,
    });
  });
});
