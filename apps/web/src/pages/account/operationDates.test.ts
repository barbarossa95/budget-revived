import { formatOperationDate, isCalendarDate, todayIso } from './operationDates';

it('«сегодня» — локальная дата устройства; дата словами без «г.»; проверка календарной даты', () => {
  // Подменяется только `Date`: остальные таймеры остаются настоящими.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T23:30:00') });
  try {
    expect(todayIso()).toBe('2026-12-20');
  } finally {
    vi.useRealTimers();
  }
  expect(formatOperationDate('2026-12-20')).toBe('20 декабря 2026');
  expect(formatOperationDate('not-a-date')).toBe('');
  expect(isCalendarDate('2026-12-20')).toBe(true);
  for (const value of ['2026-02-30', '2026-13-01', '20.12.2026', '']) {
    expect(isCalendarDate(value)).toBe(false);
  }
});
