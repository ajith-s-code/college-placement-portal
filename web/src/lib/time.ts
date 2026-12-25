export interface CountdownDisplay {
  label: string;
  sublabel: string;
  urgent: boolean;
  closed: boolean;
}

const THREE_DAYS_MS = 72 * 3600 * 1000;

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
      sublabel: urgent ? 'Closing soon' : `Closes ${formatShortDate(deadlineIso)}`,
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
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
  }).format(date);
}

export function formatDriveDate(dateStr: string): string {
  const parsed = new Date(dateStr.includes('T') ? dateStr : `${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return dateStr;
  }
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}
