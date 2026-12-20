import {
  ACCOUNT_NAME_MAX_LENGTH,
  ACCOUNT_NAME_RULES,
  accountNameLength,
  trimAccountName,
} from './accountName';
import { NAME_TOO_LONG_MESSAGE } from './messages';

/** Правило с валидатором (второе правило поля — проверка длины). */
const lengthRule = ACCOUNT_NAME_RULES.find((rule) => rule.validator !== undefined);

/** Вызывает валидатор правила так, как его вызывает форма: `rule`, значение, колбэк. */
const validate = (value: unknown): Promise<void> => {
  const validator = lengthRule?.validator;
  if (validator === undefined) return Promise.reject(new Error('нет правила с валидатором'));
  return Promise.resolve(validator({} as never, value, () => {})).then(() => undefined);
};

describe('правило названия счёта', () => {
  it('trimAccountName отбрасывает пробелы по краям', () => {
    expect(trimAccountName('  Наличные  ')).toBe('Наличные');
    expect(trimAccountName('\tКарта\n')).toBe('Карта');
  });

  it('accountNameLength: пустая строка и одни пробелы — 0', () => {
    expect(accountNameLength('')).toBe(0);
    expect(accountNameLength('   ')).toBe(0);
    expect(accountNameLength('\t\n ')).toBe(0);
  });

  it('accountNameLength: граница — 100 и 101 символ', () => {
    expect(accountNameLength('а'.repeat(100))).toBe(100);
    expect(accountNameLength('а'.repeat(101))).toBe(101);
  });

  it('accountNameLength: пробелы по краям не считаются', () => {
    expect(accountNameLength(` ${'а'.repeat(100)} `)).toBe(100);
  });

  it('accountNameLength: считает кодовые точки, а не кодовые единицы — 100 эмодзи это 100', () => {
    expect(accountNameLength('👍'.repeat(100))).toBe(100);
    expect(accountNameLength('👍'.repeat(101))).toBe(101);
  });

  it('ACCOUNT_NAME_MAX_LENGTH — 100, сообщение о длине называет то же число', () => {
    expect(ACCOUNT_NAME_MAX_LENGTH).toBe(100);
    expect(NAME_TOO_LONG_MESSAGE).toContain(String(ACCOUNT_NAME_MAX_LENGTH));
  });

  it('правила поля: обязательное название (пустое и из одних пробелов) и валидатор длины', () => {
    expect(ACCOUNT_NAME_RULES[0]).toMatchObject({
      required: true,
      whitespace: true,
      message: 'Введите название счёта.',
    });
    expect(lengthRule).toBeDefined();
  });

  it('валидатор пропускает название в пределах 100 символов', async () => {
    await expect(validate('Наличные')).resolves.toBeUndefined();
    await expect(validate(` ${'а'.repeat(100)} `)).resolves.toBeUndefined();
    // Пустое значение — забота правила `required`.
    await expect(validate('')).resolves.toBeUndefined();
  });

  it('валидатор отвергает 101 символ с русским сообщением', async () => {
    await expect(validate('а'.repeat(101))).rejects.toThrow(NAME_TOO_LONG_MESSAGE);
    await expect(validate('👍'.repeat(101))).rejects.toThrow(NAME_TOO_LONG_MESSAGE);
  });
});
