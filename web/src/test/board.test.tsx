import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { RoundProgressLine } from '../components/RoundProgressLine';
import { StatusFlap } from '../components/StatusFlap';
import { formatTimeLeft } from '../lib/time';
import { LoginPage } from '../pages/LoginPage';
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
  it('StatusFlap only flips when status changes and uses ink text on amber fill', () => {
    const { rerender } = render(<StatusFlap status="open" />);
    const initial = screen.getByTestId('status-flap');
    expect(initial).toHaveTextContent('OPEN');
    expect(initial).toHaveAttribute('data-flipped', 'false');

    rerender(<StatusFlap status="shortlisted" />);
    const updated = screen.getByTestId('status-flap');
    expect(updated).toHaveTextContent('SHORTLISTED');
    expect(updated).toHaveAttribute('data-flipped', 'true');
    expect(updated.className).toContain('flap-animate');
    expect(updated.className).toContain('bg-amber');
    expect(updated.className).toContain('text-ink');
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

  it('formatTimeLeft flags deadlines within 48 hours as urgent', () => {
    const now = new Date('2026-12-25T10:00:00Z').getTime();
    expect(formatTimeLeft('2026-12-26T04:00:00Z', now).urgent).toBe(true);
    expect(formatTimeLeft('2026-12-30T10:00:00Z', now).urgent).toBe(false);
    expect(formatTimeLeft('2026-12-24T10:00:00Z', now).closed).toBe(true);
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
  it('renders open drives, closed application progress, and register/withdraw confirmation flow', async () => {
    let appStatus: string | null = null;
    const futureSoon = new Date(Date.now() + 18 * 3600 * 1000).toISOString();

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
                deadline: futureSoon,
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
    expect(screen.getByText('Cloud Operations Associate')).toBeInTheDocument();
    expect(screen.getByText(/drive closed/i)).toBeInTheDocument();
    expect(screen.getByText('SHORTLISTED')).toBeInTheDocument();

    // Register updates status flap to REGISTERED and swaps button to Withdraw
    fireEvent.click(screen.getByRole('button', { name: /^register$/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^withdraw$/i })).toBeInTheDocument();
    });
    expect(screen.getByText(/registered for zenith softworks/i)).toBeInTheDocument();

    // Withdraw asks for confirmation inline, then updates to Re-register
    fireEvent.click(screen.getByRole('button', { name: /^withdraw$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^re-register$/i })).toBeInTheDocument();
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
