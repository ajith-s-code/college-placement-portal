import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { OfficerManageNav } from '../components/OfficerManageNav';
import { AdminAuditLogPage } from '../pages/AdminAuditLogPage';
import { AdminStaffPage } from '../pages/AdminStaffPage';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Officer reused management screens', () => {
  it('hides the Super Admins filter pill when signed in as Placement Officer', async () => {
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/config')) {
        return jsonResponse({ demoMode: false, uploadsEnabled: true, emailEnabled: true });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({
          user: {
            id: '10',
            name: 'Officer One',
            email: 'officer1@campus-fake.edu',
            role: 'admin',
            departmentId: null,
            mustChangePassword: false,
            mfaEnabled: true,
          },
          csrfToken: 'csrf-1',
          mfaRequired: false,
          mfaEnrolled: true,
        });
      }
      if (url.includes('/api/super-admin/departments')) {
        return jsonResponse({ items: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 1 } });
      }
      if (url.includes('/api/super-admin/staff')) {
        return jsonResponse({
          items: [
            {
              id: '11',
              name: 'Officer Two',
              email: 'officer2@campus-fake.edu',
              role: 'admin',
              departmentId: null,
              departmentName: null,
              departmentStream: null,
              isActive: true,
              activatedAt: '2026-12-01T00:00:00Z',
              mfaEnabled: true,
              createdAt: '2026-12-01T00:00:00Z',
            },
          ],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <MemoryRouter initialEntries={['/officer/manage/staff']}>
        <AuthProvider>
          <AdminStaffPage subNav={<OfficerManageNav />} />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Officer Two')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Super Admins' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset 2-step login' })).toBeInTheDocument();
  });

  it('displays System administrator for masked Super Admin audit entries', async () => {
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/config')) {
        return jsonResponse({ demoMode: false, uploadsEnabled: true, emailEnabled: true });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({
          user: {
            id: '10',
            name: 'Officer One',
            email: 'officer1@campus-fake.edu',
            role: 'admin',
            departmentId: null,
            mustChangePassword: false,
            mfaEnabled: true,
          },
          csrfToken: 'csrf-1',
          mfaRequired: false,
          mfaEnrolled: true,
        });
      }
      if (url.includes('/api/super-admin/audit-logs')) {
        return jsonResponse({
          items: [
            {
              id: '1',
              actorId: null,
              actorEmail: 'System administrator',
              action: 'department.created',
              details: { name: 'B.Sc. Physics' },
              createdAt: '2026-12-30T10:00:00Z',
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <MemoryRouter initialEntries={['/officer/manage/activity']}>
        <AuthProvider>
          <AdminAuditLogPage subNav={<OfficerManageNav />} />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/By System administrator/i)).toBeInTheDocument();
    });
  });
});
