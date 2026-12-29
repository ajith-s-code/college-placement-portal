/**
 * Formats an optional CGPA value for display. Returns "Not provided" when empty.
 */
export function formatCgpa(cgpa: number | null | undefined): string {
  return cgpa !== null && cgpa !== undefined ? cgpa.toFixed(2) : 'Not provided';
}
