import {
  CURRENCY_SIGN,
  MINUS_SIGN,
  THOUSANDS_SEPARATOR,
  formatMoney,
  isZeroAmount,
  normalizeAmount,
  signedAmount,
} from './money';

/*
 * Ожидаемые суммы собираются из констант модуля, а не набираются буквально:
 * неразрывный пробел и типографский минус в исходнике неразличимы для глаза
 * и легко подменяются обычными пробелом и дефисом.
 */

it('форматирование: группы по три через неразрывный пробел, запятая, знак рубля; типографский минус; знак дохода и расхода', () => {
  expect(formatMoney('12345.67')).toBe(`12${THOUSANDS_SEPARATOR}345,67 ${CURRENCY_SIGN}`);
  expect(formatMoney('-50.10')).toBe(`${MINUS_SIGN}50,10 ${CURRENCY_SIGN}`);
  expect(formatMoney('0.00')).toBe(`0,00 ${CURRENCY_SIGN}`);
  expect(formatMoney('-1234567.89')).toBe(
    `${MINUS_SIGN}1${THOUSANDS_SEPARATOR}234${THOUSANDS_SEPARATOR}567,89 ${CURRENCY_SIGN}`,
  );
  expect(signedAmount({ amount: '12345.67', type: 'income' }).startsWith('+')).toBe(true);
  expect(signedAmount({ amount: '12345.67', type: 'expense' }).startsWith(MINUS_SIGN)).toBe(true);
});

it('нормализация: запятая, целое и одна цифра после точки приводятся к формату сервера; негодное — null; ноль распознаётся', () => {
  expect(normalizeAmount('1234,56')).toBe('1234.56');
  expect(normalizeAmount('500')).toBe('500.00');
  expect(normalizeAmount('12,5')).toBe('12.50');
  expect(normalizeAmount('abc')).toBeNull();
  expect(normalizeAmount('12.345')).toBeNull();
  expect(normalizeAmount('100000000.00')).toBeNull();
  expect(normalizeAmount('1.2.3')).toBeNull();
  expect(normalizeAmount('0,00')).toBe('0.00');
  expect(isZeroAmount('0.00')).toBe(true);
  expect(isZeroAmount('1234.56')).toBe(false);
});
