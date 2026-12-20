/**
 * Момент приглашения (ISO 8601, UTC) — датой и временем на русском в часовом поясе устройства:
 * «21 декабря 2026 г. в 10:00». Неразборная метка — пустая строка (строка остаётся без даты,
 * а не с техническим текстом).
 */
export const formatInviteMoment = (iso: string, timeZone?: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(date);
};
