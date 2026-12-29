export type CompanyFormStatus =
  | 'not_registered'
  | 'link_opened'
  | 'submitted'
  | 'confirmed'
  | 'rejected';

export const FORM_STATUS_LABELS: Record<CompanyFormStatus, string> = {
  not_registered: 'Not registered',
  link_opened: 'Link opened',
  submitted: 'Submitted (not verified)',
  confirmed: 'Confirmed',
  rejected: 'Rejected',
};

export function formStatusBadgeClass(status: CompanyFormStatus): string {
  switch (status) {
    case 'confirmed':
      return 'bg-green text-paper';
    case 'submitted':
      return 'bg-board text-paper';
    case 'link_opened':
      return 'bg-amber font-bold text-ink';
    case 'rejected':
      return 'bg-red text-paper';
    default:
      return 'border border-rule bg-surface-alt text-ink';
  }
}
