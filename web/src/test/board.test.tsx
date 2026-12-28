import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { RoundProgressLine } from '../components/RoundProgressLine';
import { StatusFlap } from '../components/StatusFlap';
import { formatDateTime, formatTimeLeft } from '../lib/time';
import { ActivateAccountPage } from '../pages/ActivateAccountPage';
import { ChangePasswordPage } from '../pages/ChangePasswordPage';
import { LoginPage } from '../pages/LoginPage';
import { ResetPasswordPage } from '../pages/ResetPasswordPage';
import { StudentHomePage } from '../pages/StudentHomePage';

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Departure Board design system primitives', () => {
  it('StatusFlap uses sentence case, hides split line at rest, and flips only when status changes', async () => {
    const { rerender } = render(<StatusFlap status="open" />);
    const initial = screen.getByTestId('status-flap');
    expect(initial).toHaveTextContent('Open');
    expect(initial).toHaveAttribute('data-flipped', 'false');
    expect(initial.className).not.toContain('flap-tile');
    expect(initial.className).not.toContain('flap-animate');

    rerender(<StatusFlap status="shortlisted" />);
    const updated = screen.getByTestId('status-flap');
    expect(updated).toHaveTextContent('Shortlisted');
    expect(updated).toHaveAttribute('data-flipped', 'true');
    expect(updated.className).toContain('flap-animate');
    expect(updated.className).toContain('flap-tile');
    expect(updated.className).toContain('bg-amber');
    expect(updated.className).toContain('text-ink');

    // Split line disappears once the flip finishes (guaranteed by timeout + animationEnd)
    fireEvent.animationEnd(updated);
    await waitFor(() => {
      expect(screen.getByTestId('status-flap').className).not.toContain('flap-tile');
    });
  });

  it('RoundProgressLine shows round numbers, final flag, and plain outcomes', () => {
    render(
      <RoundProgressLine
        rounds={[
          { roundNo: 1, name: 'Online Test', isFinal: false, outcome: 'cleared' },
          { roundNo: 2, name: 'Technical', isFinal: false, outcome: 'absent' },
          { roundNo: 3, name: 'HR Panel', isFinal: true, outcome: null },
        ]}
      />,
    );
    expect(screen.getByText('Online Test')).toBeInTheDocument();
    expect(screen.getByText('Cleared')).toBeInTheDocument();
    expect(screen.getByText('Absent')).toBeInTheDocument();
    expect(screen.getByText('Final')).toBeInTheDocument();
    expect(screen.getByText('Awaiting result')).toBeInTheDocument();
  });

  it('formatTimeLeft flags deadlines within 3 days (72 hours) as Closing soon', () => {
    const now = new Date('2026-12-25T10:00:00Z').getTime();
    const withinThreeDays = formatTimeLeft('2026-12-28T06:00:00Z', now);
    expect(withinThreeDays.urgent).toBe(true);
    expect(withinThreeDays.sublabel).toBe('Closing soon');

    const later = formatTimeLeft('2026-12-30T10:00:00Z', now);
    expect(later.urgent).toBe(false);
    expect(later.sublabel).not.toBe('Closing soon');

    const closed = formatTimeLeft('2026-12-24T10:00:00Z', now);
    expect(closed.closed).toBe(true);
    expect(closed.label).toBe('Closed');
  });

  it('formatDateTime displays readable format like "5 Feb 2027, 5:00 pm"', () => {
    const localDate = new Date(2027, 1, 5, 17, 0, 0).toISOString();
    expect(formatDateTime(localDate)).toBe('5 Feb 2027, 5:00 pm');
  });
});

describe('LoginPage', () => {
  it('renders email and password without any role selector', async () => {
    mockFetch(async (url) => {
      if (url.includes('/api/auth/me')) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByLabelText(/email address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/role/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /forgot your password/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled();
    });
  });
});

describe('StudentHomePage departure board', () => {
  it('renders streamlined board without subtitle/count, highlights <3d drives in amber, and uses filled Register vs outlined Re-register', async () => {
    let appStatus: string | null = null;
    const future2d = new Date(Date.now() + 50 * 3600 * 1000).toISOString();

    mockFetch(async (url, init) => {
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: '1',
              name: 'Ananya Verma',
              email: 'ananya@fake.edu',
              role: 'student',
              departmentId: 1,
              mustChangePassword: false,
            },
            csrfToken: 'test-csrf',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/api/student/drives/open')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '10',
                title: 'Associate Software Engineer',
                companyName: 'Zenith Softworks (Fake)',
                location: 'Bengaluru',
                packageDetails: '8.5 LPA',
                driveDate: '2027-01-20',
                deadline: future2d,
                minCgpa: 7.0,
                maxArrears: 0,
                roundCount: 3,
                applicationId: appStatus ? '101' : null,
                applicationStatus: appStatus,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/api/student/applications')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                applicationId: '202',
                driveId: '20',
                driveTitle: 'Cloud Operations Associate',
                companyName: 'Harbor Cloud Corp (Fake)',
                location: 'Pune',
                packageDetails: '6.8 LPA',
                driveDate: '2026-12-10',
                deadline: '2026-12-01T00:00:00Z',
                driveStatus: 'closed',
                status: 'shortlisted',
                canWithdraw: false,
                canReregister: false,
                rounds: [
                  { roundNo: 1, name: 'Linux Test', isFinal: false, outcome: 'cleared' },
                  { roundNo: 2, name: 'Final Panel', isFinal: true, outcome: null },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/student/drives/10/register') && init?.method === 'POST') {
        appStatus = 'registered';
        return new Response(JSON.stringify({ application: { id: '101', status: 'registered' } }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/student/drives/10/withdraw') && init?.method === 'POST') {
        appStatus = 'withdrawn';
        return new Response(JSON.stringify({ application: { id: '101', status: 'withdrawn' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <StudentHomePage />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Associate Software Engineer')).toBeInTheDocument();
    });

    // Removed eyebrow & count badge
    expect(screen.queryByText(/live campus schedule/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/drives? open/i)).not.toBeInTheDocument();

    // Sentence-case headings & statuses
    expect(screen.getByRole('heading', { name: 'Open drives' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your applications' })).toBeInTheDocument();
    expect(screen.getByText('Shortlisted')).toBeInTheDocument();
    expect(screen.getByText(/drive closed/i)).toBeInTheDocument();

    // Closing within 3 days -> amber fill + "Closing soon"
    const countdown = screen.getByTestId('countdown-10');
    expect(countdown).toHaveAttribute('data-urgent', 'true');
    expect(countdown.className).toContain('bg-amber');
    expect(countdown).toHaveTextContent('Closing soon');

    // Filled Register button
    const registerBtn = screen.getByRole('button', { name: 'Register' });
    expect(registerBtn.className).toContain('bg-board');
    expect(registerBtn.className).toContain('text-paper');

    fireEvent.click(registerBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
    });

    // Withdraw confirmation -> outlined Re-register button
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      const reregBtn = screen.getByRole('button', { name: 'Re-register' });
      expect(reregBtn.className).toContain('border-board');
      expect(reregBtn.className).toContain('bg-paper');
      expect(reregBtn.className).toContain('text-board');
    });
  });

  it('shows empty and error states with retry in plain wording', async () => {
    let fail = true;
    mockFetch(async (url) => {
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: '1',
              name: 'Ananya',
              email: 'ananya@fake.edu',
              role: 'student',
              departmentId: 1,
              mustChangePassword: false,
            },
            csrfToken: 'csrf',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (fail) {
        return new Response(JSON.stringify({ error: 'Board temporarily unavailable.' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <StudentHomePage />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Board temporarily unavailable.');
    });

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => {
      expect(screen.getByText('No open drives right now')).toBeInTheDocument();
      expect(screen.getByText('No applications yet')).toBeInTheDocument();
    });
  });
});

describe('Minimum 12-character password validation', () => {
  it('enforces 12 characters on ActivateAccountPage, ResetPasswordPage, and ChangePasswordPage', () => {
    const { unmount: unmountAct } = render(
      <MemoryRouter initialEntries={['/activate?token=abcdefghijklmnopqrstuv']}>
        <ActivateAccountPage />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/create password \(12\+ characters\)/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/create password/i), { target: { value: 'ShortPass1!' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'ShortPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activate account' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Password must be at least 12 characters long.');
    unmountAct();

    const { unmount: unmountReset } = render(
      <MemoryRouter initialEntries={['/reset-password?token=abcdefghijklmnopqrstuv']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    );
    expect(screen.getByText(/at least 12 characters/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'ShortPass1!' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'ShortPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Password must be at least 12 characters long.');
    unmountReset();

    render(
      <MemoryRouter>
        <AuthProvider>
          <ChangePasswordPage />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/new password \(12\+ characters\)/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'OldPassword!12' } });
    fireEvent.change(screen.getByLabelText(/new password \(12\+ characters\)/i), { target: { value: 'ShortPass1!' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'ShortPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(screen.getByRole('alert')).toHaveTextContent('New password must be at least 12 characters long.');
  });
});
