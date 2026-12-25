import type { OperationResponse } from '../../shared/api/generated/model';

/*
 * Суммы — строки от запроса до экрана: сервер отдаёт и принимает десятичные строки
 * с двумя знаками копеек, вещественная арифметика не используется ни разу (сумма
 * из 8 цифр с копейками не проходит через `Number`). Правила — строковые и те же,
 * что в контракте.
 */

/** Каноническая сумма — формат сервера: до 8 цифр, точка, ровно две цифры копеек. */
export const AMOUNT_PATTERN = /^[0-9]{1,8}\.[0-9]{2}$/;

/** Знак рубля после числа: валюта в контракте не задана, сумма всегда в рублях. */
export const CURRENCY_SIGN = '₽';
/** Типографский минус (U+2212) вместо дефиса клавиатуры. */
export const MINUS_SIGN = '\u2212';
/** Неразрывный пробел (U+00A0) между группами разрядов. */
export const THOUSANDS_SEPARATOR = '\u00A0';

/**
 * Ввод поля «Сумма» — каноническая строка сервера; то, что не приводится, — `null`.
 *
 * Пробелы по краям отбрасываются, запятая становится точкой (на iOS с русской локалью
 * десятичная клавиатура даёт запятую), целое число получает «.00», одна цифра после
 * точки дополняется нулём («12,5» → «12.50»). Всё остальное — лишние точки и цифры,
 * буквы, знак, дробь длиннее двух цифр, 9 цифр — отвергается шаблоном. Ноль шаблон
 * проходит: его ловит `isZeroAmount` (сообщение формы другое).
 */
export const normalizeAmount = (raw: string): string | null => {
  const value = raw.trim().replaceAll(',', '.');
  const dot = value.indexOf('.');
  let candidate = value;
  if (dot === -1) {
    candidate = `${value}.00`;
  } else if (value.length - dot === 2) {
    // После точки ровно один символ.
    candidate = `${value}0`;
  }
  return AMOUNT_PATTERN.test(candidate) ? candidate : null;
};

/** Нулевая каноническая сумма («0.00»); ведущие нули тоже ноль. */
export const isZeroAmount = (canonical: string): boolean => /^0+\.00$/.test(canonical);

/**
 * Сумма из ответа сервера — русский формат: типографский минус вместо «-», группы
 * по три разряда через неразрывный пробел, запятая, две цифры копеек, пробел и знак
 * рубля: «-1234567.89» → «−1 234 567,89 ₽», «0.00» → «0,00 ₽».
 */
export const formatMoney = (decimal: string): string => {
  const negative = decimal.startsWith('-');
  const [whole, fraction = '00'] = (negative ? decimal.slice(1) : decimal).split('.');
  // Разделитель ставится на каждой границе внутри числа, за которой остаётся кратное
  // трём число цифр.
  const grouped = whole.replaceAll(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS_SEPARATOR);
  return `${negative ? MINUS_SIGN : ''}${grouped},${fraction} ${CURRENCY_SIGN}`;
};

/**
 * Сумма операции со знаком: «+» — доход, «−» — расход. Сумма сервера всегда
 * положительна, знак задаёт тип, поэтому знак в тексте делает смысл строки
 * независимым от цвета.
 */
export const signedAmount = ({
  amount,
  type,
}: Pick<OperationResponse, 'amount' | 'type'>): string =>
  `${type === 'income' ? '+' : MINUS_SIGN}${formatMoney(amount)}`;
