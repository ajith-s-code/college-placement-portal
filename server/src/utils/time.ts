const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const INDIA_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: false,
});

function parseTimestamp(value: string | Date): Date {
  if (value instanceof Date) {
    return value;
  }
  const trimmed = value.trim();
  // Normalize PostgreSQL text timestamps like "2027-02-05 04:00:00+05:30" or "+00"
  const normalized = trimmed
    .replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/, '$1T$2')
    .replace(/([+-]\d{2})$/, '$1:00');
  return new Date(normalized);
}

/**
 * Formats a timestamp in India time (Asia/Kolkata) as "5 Feb 2027, 5:00 pm".
 */
export function formatIndiaDateTime(value: string | Date): string {
  const date = parseTimestamp(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  const parts = INDIA_PARTS_FORMATTER.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }

  const day = Number(map.day);
  const monthIdx = Number(map.month) - 1;
  const year = map.year;
  const hour24 = Number(map.hour) % 24;
  const minute = map.minute ?? '00';
  const period = hour24 >= 12 ? 'pm' : 'am';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;

  return `${day} ${SHORT_MONTHS[monthIdx]} ${year}, ${hour12}:${minute} ${period}`;
}
