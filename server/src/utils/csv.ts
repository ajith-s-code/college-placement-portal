/**
 * Escapes a single CSV cell per RFC 4180 and guards against spreadsheet formula
 * injection (DDE / Excel / LibreOffice / Google Sheets).
 * Values starting with '=', '+', '-', '@', tab, or CR are prefixed with a
 * leading single quote so spreadsheet apps treat them as plain text.
 */
export function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function buildCsv(headers: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  const lines = [
    headers.map((h) => csvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => csvCell(cell)).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
