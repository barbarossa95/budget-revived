/*
 * Даты операции — календарные «ГГГГ-ММ-ДД», тот же формат, что в контракте: нативное
 * поле даты окна отдаёт и принимает его без преобразований.
 */

/** Календарная дата «ГГГГ-ММ-ДД»; существование самой даты проверяется отдельно. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/*
 * Русская длинная дата в поясе UTC: календарная дата не сдвигается поясом устройства
 * (в отличие от моментов времени в `pages/sharing/inviteDates`).
 */
const LONG_DATE = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/**
 * Сегодняшняя дата устройства — локальная, компонентами `getFullYear`/`getMonth`/
 * `getDate`: `toISOString()` дал бы дату UTC, которая вокруг полуночи в восточных
 * поясах уже другая. Начальное значение поля «Дата» окна.
 */
export const todayIso = (): string => {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/**
 * Строка — существующая календарная дата «ГГГГ-ММ-ДД»: «2026-02-30» и «2026-13-01»
 * отвергаются. Браузер не отдаёт негодную дату значением поля (частично введённая
 * дата даёт пустое значение, которое ловит правило даты формы), но правило на это
 * не полагается.
 */
export const isCalendarDate = (value: string): boolean => {
  if (!DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  // Обратное преобразование: несуществующий день `Date` молча сдвигает на следующий
  // месяц («2026-02-30» → 2 марта), поэтому одного разбора мало.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/**
 * Дата операции словами — «20 декабря 2026». Собирается из частей `formatToParts`:
 * `format()` той же локали добавляет суффикс «г.», которого нет в требованиях.
 * Неразборная дата — пустая строка (технический текст наружу не передаётся).
 */
export const formatOperationDate = (iso: string): string => {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  const parts = LONG_DATE.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('day')} ${part('month')} ${part('year')}`;
};

/** Вместо даты у операции без даты (кандидаты). */
export const NO_DATE_LABEL = 'без даты';
