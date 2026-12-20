import { formatInviteMoment } from './inviteDates';

it('метка — днём, месяцем словами, годом, часами и минутами в заданном поясе; неразборная — пустая строка', () => {
  const utc = formatInviteMoment('2026-12-21T10:00:00Z', 'UTC');
  expect(utc).toContain('21 декабря 2026');
  expect(utc).toContain('10:00');
  expect(formatInviteMoment('2026-12-21T10:00:00Z', 'Asia/Tokyo')).toContain('19:00');
  expect(formatInviteMoment('not-a-date')).toBe('');
});
