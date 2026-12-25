export interface CountdownDisplay {
  label: string;
  sublabel: string;
  urgent: boolean;
  closed: boolean;
}

/**
 * Formats remaining time until a drive deadline in crisp departure-board units.
 * Marks drives closing within 48 hours as urgent (amber fill with ink text).
 */
export function formatTimeLeft(deadlineIso: string, nowMs: number = Date.now()): CountdownDisplay {
  const targetMs = new Date(deadlineIso).getTime();
  const diffMs = targetMs - nowMs;

  if (!Number.isFinite(targetMs) || diffMs <= 0) {
    return {
      label: 'CLOSED',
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
  const urgent = diffMs <= 48 * 3600 * 1000;

  if (days >= 1) {
    return {
      label: `${days}D ${String(hours).padStart(2, '0')}H`,
      sublabel: urgent ? 'Closing soon' : formatShortDate(deadlineIso),
      urgent,
      closed: false,
    };
  }

  if (hours >= 1) {
    return {
      label: `${String(hours).padStart(2, '0')}H ${String(minutes).padStart(2, '0')}M`,
      sublabel: 'Closes today',
      urgent: true,
      closed: false,
    };
  }

  return {
    label: `${minutes}M LEFT`,
    sublabel: 'Closing now',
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
