export interface CountdownDisplay {
  label: string;
  sublabel: string;
  urgent: boolean;
  closed: boolean;
}

const THREE_DAYS_MS = 72 * 3600 * 1000;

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

function getIndiaParts(date: Date) {
  const map: Record<string, string> = {};
  for (const part of INDIA_PARTS_FORMATTER.formatToParts(date)) {
    map[part.type] = part.value;
  }
  const day = Number(map.day);
  const monthIdx = Number(map.month) - 1;
  const year = map.year;
  const hour24 = Number(map.hour) % 24;
  const minute = map.minute ?? '00';
  const period = hour24 >= 12 ? 'pm' : 'am';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return { day, month: SHORT_MONTHS[monthIdx], year, hour12, minute, period };
}

/**
 * Formats an ISO timestamp in India time (Asia/Kolkata) like "5 Feb 2027, 5:00 pm".
 */
export function formatDateTime(iso: string): string {
  const normalized = iso
    .trim()
    .replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/, '$1T$2')
    .replace(/([+-]\d{2})$/, '$1:00');
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const p = getIndiaParts(date);
  return `${p.day} ${p.month} ${p.year}, ${p.hour12}:${p.minute} ${p.period}`;
}

/**
 * Formats remaining time until a drive deadline.
 * Marks drives closing within 3 days (72 hours) as urgent (amber fill with ink text)
 * with the plain-language label "Closing soon".
 */
export function formatTimeLeft(deadlineIso: string, nowMs: number = Date.now()): CountdownDisplay {
  const targetMs = new Date(deadlineIso).getTime();
  const diffMs = targetMs - nowMs;

  if (!Number.isFinite(targetMs) || diffMs <= 0) {
    return {
      label: 'Closed',
      sublabel: 'Registration ended',
      urgent: false,
      closed: true,
    };
  }

  const totalMinutes = Math.max(1, Math.floor(diffMs / 60_000));
  const totalHours = Math.floor(totalMinutes / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const minutes = totalMinutes % 60;
  const urgent = diffMs <= THREE_DAYS_MS;

  if (days >= 1) {
    return {
      label: `${days}d ${String(hours).padStart(2, '0')}h`,
      sublabel: urgent ? 'Closing soon' : formatDateTime(deadlineIso),
      urgent,
      closed: false,
    };
  }

  if (hours >= 1) {
    return {
      label: `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`,
      sublabel: 'Closing soon',
      urgent: true,
      closed: false,
    };
  }

  return {
    label: `${minutes}m left`,
    sublabel: 'Closing soon',
    urgent: true,
    closed: false,
  };
}

export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const p = getIndiaParts(date);
  return `${p.day} ${p.month} ${p.year}`;
}

export function formatDriveDate(dateStr: string): string {
  const parsed = new Date(dateStr.includes('T') ? dateStr : `${dateStr}T00:00:00+05:30`);
  if (Number.isNaN(parsed.getTime())) {
    return dateStr;
  }
  const p = getIndiaParts(parsed);
  return `${p.day} ${p.month} ${p.year}`;
}
